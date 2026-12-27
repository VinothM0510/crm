import fs from 'fs';
import os from 'os';
import path from 'path';
import { spawn } from 'child_process';
import archiver from 'archiver';
import ExcelJS from 'exceljs';
import { db } from '../../db/knex';
import { getSetting } from '../../core/settings';
import { config } from '../../config';
import { AppError, conflict, notFound } from '../../core/errors';
import { log } from '../../core/logger';
import { registerRecurring } from '../../core/jobs';

/**
 * Full backup = the whole database (every table: leads, enquiries, bookings, payments, users, settings...)
 * plus the uploaded files and photos, in one .zip file. Each zip has a small .json file beside it
 * with the row counts, so the list can show what is inside without opening the zip.
 */
export const backupDir = () => path.resolve(config.BACKUP_DIR);
const uploadDir = () => path.resolve(config.UPLOAD_DIR);

export const BACKUP_NAME = /^(crm|auto)-backup_[0-9A-Za-z_-]+\.zip$/;
const KEEP_AUTO = 30; // automatic backups older than the newest 30 are removed; manual ones are never removed

export interface BackupInfo {
  name: string;
  kind: 'manual' | 'auto';
  createdAt: string;
  createdBy: string | null;
  size: number;
  counts: Record<string, number>;
  files: number;
}

function findDump(): string {
  const candidates = [config.MYSQLDUMP_PATH, 'C:\\xampp\\mysql\\bin\\mysqldump.exe', '/usr/bin/mysqldump', '/usr/local/bin/mysqldump'].filter(Boolean);
  for (const c of candidates) if (fs.existsSync(c)) return c;
  return 'mysqldump'; // hope it is on the PATH
}

/** "2026-12-19_11-20-45-AM": sorts by date and shows a 12-hour clock */
function stamp(d = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  const h = d.getHours() % 12 || 12;
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(h)}-${p(d.getMinutes())}-${p(d.getSeconds())}-${d.getHours() < 12 ? 'AM' : 'PM'}`;
}

function dumpDatabase(target: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const args = [
      `--host=${config.DB_HOST}`, `--port=${config.DB_PORT}`, `--user=${config.DB_USER}`,
      '--single-transaction', '--routines', '--triggers', '--default-character-set=utf8mb4', '--add-drop-table',
      `--result-file=${target}`, config.DB_NAME,
    ];
    const child = spawn(findDump(), args, { env: { ...process.env, MYSQL_PWD: config.DB_PASSWORD }, windowsHide: true });
    let err = '';
    child.stderr.on('data', (c) => { err += String(c); });
    child.on('error', (e) => reject(new AppError(500, 'BACKUP_FAILED', `Could not start mysqldump (${e.message}). Set MYSQLDUMP_PATH in api/.env.`)));
    child.on('close', (code) => (code === 0 ? resolve() : reject(new AppError(500, 'BACKUP_FAILED', `The database backup failed: ${err.trim().slice(0, 300) || `exit code ${code}`}`))));
  });
}

function zipUp(zipPath: string, sqlPath: string, info: object): Promise<number> {
  return new Promise((resolve, reject) => {
    const out = fs.createWriteStream(zipPath);
    const zip = archiver('zip', { zlib: { level: 6 } });
    let files = 0;
    out.on('close', () => resolve(files));
    out.on('error', reject);
    zip.on('error', reject);
    zip.pipe(out);
    zip.file(sqlPath, { name: 'crm.sql' });
    if (fs.existsSync(uploadDir())) {
      for (const f of fs.readdirSync(uploadDir(), { withFileTypes: true })) {
        if (!f.isFile()) continue;
        zip.file(path.join(uploadDir(), f.name), { name: `uploads/${f.name}` });
        files++;
      }
    }
    zip.append(JSON.stringify(info, null, 2), { name: 'README.json' });
    void zip.finalize();
  });
}

async function counts(): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  for (const t of ['leads', 'enquiries', 'bookings', 'booking_payments', 'follow_ups', 'notes', 'users', 'services', 'email_logs']) {
    try { out[t] = Number(((await db(t).count({ c: '*' }).first()) as any).c); } catch { /* table missing: skip */ }
  }
  return out;
}

let busy = false;

export async function createBackup(kind: 'manual' | 'auto', createdBy: string | null): Promise<BackupInfo> {
  if (busy) throw conflict('A backup is already running. Please wait a moment.', null, 'BACKUP_RUNNING');
  busy = true;
  const tmpSql = path.join(os.tmpdir(), `crm-dump-${process.pid}-${Date.now()}.sql`);
  try {
    fs.mkdirSync(backupDir(), { recursive: true });
    const name = `${kind === 'auto' ? 'auto' : 'crm'}-backup_${stamp()}.zip`;
    const finalZip = path.join(backupDir(), name);
    const partZip = `${finalZip}.part`;
    await dumpDatabase(tmpSql);
    const sqlSize = fs.statSync(tmpSql).size;
    if (sqlSize < 5000) throw new AppError(500, 'BACKUP_FAILED', 'The backup file came out too small, so it was not kept.');
    const info = { createdAt: new Date().toISOString(), kind, createdBy, database: config.DB_NAME, counts: await counts() };
    const files = await zipUp(partZip, tmpSql, info);
    fs.renameSync(partZip, finalZip);
    fs.writeFileSync(`${finalZip}.json`, JSON.stringify({ ...info, files }));
    if (kind === 'auto') pruneAuto();
    return { name, kind, createdAt: info.createdAt, createdBy, size: fs.statSync(finalZip).size, counts: info.counts, files };
  } finally {
    fs.rmSync(tmpSql, { force: true });
    busy = false;
  }
}

export function listBackups(): BackupInfo[] {
  if (!fs.existsSync(backupDir())) return [];
  return fs.readdirSync(backupDir())
    .filter((f) => BACKUP_NAME.test(f))
    .map((name) => {
      const full = path.join(backupDir(), name);
      const st = fs.statSync(full);
      let meta: any = {};
      try { meta = JSON.parse(fs.readFileSync(`${full}.json`, 'utf8')); } catch { /* old or hand-made backup: no details */ }
      return {
        name, kind: (name.startsWith('auto') ? 'auto' : 'manual') as 'auto' | 'manual', createdAt: meta.createdAt ?? st.mtime.toISOString(),
        createdBy: meta.createdBy ?? null, size: st.size, counts: meta.counts ?? {}, files: meta.files ?? 0,
      };
    })
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export function backupPath(name: string): string {
  if (!BACKUP_NAME.test(name) || name !== path.basename(name)) throw notFound('Backup');
  const full = path.join(backupDir(), name);
  if (!fs.existsSync(full)) throw notFound('Backup');
  return full;
}

export function deleteBackup(name: string) {
  const full = backupPath(name);
  fs.rmSync(full, { force: true });
  fs.rmSync(`${full}.json`, { force: true });
}

function pruneAuto() {
  for (const old of listBackups().filter((b) => b.kind === 'auto').slice(KEEP_AUTO)) deleteBackup(old.name);
}

// ====================================================================== enquiries as Excel
export const ENQUIRY_BACKUP_NAME = /^(enq|enq-auto)-backup_[0-9A-Za-z_-]+\.xlsx$/;

export interface EnquiryBackupInfo { name: string; kind: 'manual' | 'auto'; createdAt: string; createdBy: string | null; size: number; count: number }

/** Every enquiry ever received (newest first, spam included) as an Excel workbook; times are 12-hour in the company time zone. */
export async function buildEnquiriesWorkbook(): Promise<{ workbook: ExcelJS.Workbook; count: number }> {
  const tz = (await getSetting<{ timezone?: string }>('company'))?.timezone || 'Asia/Kolkata';
  const when = (d: unknown) => {
    if (!d) return '';
    try {
      return new Intl.DateTimeFormat('en-IN', { timeZone: tz, day: '2-digit', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true }).format(new Date(d as string)).replace(/\b(am|pm)\b/, (m) => m.toUpperCase());
    } catch { return new Date(d as string).toISOString(); }
  };
  const rows = await db('enquiries as e')
    .leftJoin('services as s', 's.id', 'e.service_id')
    .leftJoin('lead_sources as src', 'src.id', 'e.source_id')
    .orderBy('e.id', 'desc').limit(100_000)
    .select('e.*', 's.name as service_name', 's.product_code', 'src.name as source_name');

  const workbook = new ExcelJS.Workbook();
  const ws = workbook.addWorksheet('Enquiries');
  ws.columns = [
    { header: 'Enquiry ID', key: 'id', width: 11 }, { header: 'Received', key: 'created', width: 22 }, { header: 'Full name', key: 'name', width: 24 },
    { header: 'Email', key: 'email', width: 30 }, { header: 'Phone', key: 'phone', width: 18 }, { header: 'Alternate phone', key: 'alt', width: 18 },
    { header: 'Project', key: 'project', width: 22 }, { header: 'Product ID', key: 'code', width: 12 }, { header: 'Message', key: 'message', width: 50 },
    { header: 'How they know us', key: 'heard', width: 20 }, { header: 'Source', key: 'source', width: 16 }, { header: 'Status', key: 'status', width: 12 },
    { header: 'Lead ID', key: 'lead', width: 9 }, { header: 'Repeat visitor', key: 'repeat', width: 14 }, { header: 'Location', key: 'location', width: 18 },
    { header: 'City', key: 'city', width: 14 }, { header: 'Budget', key: 'budget', width: 14 }, { header: 'Page', key: 'page', width: 36 },
    { header: 'Came from', key: 'ref', width: 30 }, { header: 'UTM source', key: 'us', width: 14 }, { header: 'UTM medium', key: 'um', width: 14 },
    { header: 'UTM campaign', key: 'uc', width: 20 }, { header: 'Device', key: 'device', width: 10 }, { header: 'Consent given', key: 'consent', width: 13 },
    { header: 'Spam reason', key: 'spam', width: 22 },
  ];
  for (const r of rows as any[]) {
    ws.addRow({
      id: r.id, created: when(r.created_at), name: r.name, email: r.email, phone: r.phone_e164 ?? r.phone_raw, alt: r.alternate_phone,
      project: r.service_name, code: r.product_code, message: r.message, heard: r.heard_from, source: r.source_name, status: r.status,
      lead: r.lead_id, repeat: r.is_repeat ? 'Yes' : 'No', location: r.location, city: r.city, budget: r.budget_range, page: r.page_url,
      ref: r.referrer, us: r.utm_source, um: r.utm_medium, uc: r.utm_campaign, device: r.device_type, consent: r.consent_given ? 'Yes' : 'No', spam: r.spam_reason,
    });
  }
  ws.getRow(1).font = { bold: true };
  ws.views = [{ state: 'frozen', ySplit: 1 }];
  ws.autoFilter = { from: 'A1', to: { row: 1, column: ws.columns.length } };
  ws.getColumn('message').alignment = { wrapText: true, vertical: 'top' };
  return { workbook, count: rows.length };
}

export async function createEnquiryBackup(kind: 'manual' | 'auto', createdBy: string | null): Promise<EnquiryBackupInfo> {
  fs.mkdirSync(backupDir(), { recursive: true });
  const name = `${kind === 'auto' ? 'enq-auto' : 'enq'}-backup_${stamp()}.xlsx`;
  const full = path.join(backupDir(), name);
  const { workbook, count } = await buildEnquiriesWorkbook();
  await workbook.xlsx.writeFile(`${full}.part`);
  fs.renameSync(`${full}.part`, full);
  const createdAt = new Date().toISOString();
  fs.writeFileSync(`${full}.json`, JSON.stringify({ createdAt, kind, createdBy, count }));
  if (kind === 'auto') for (const old of listEnquiryBackups().filter((b) => b.kind === 'auto').slice(KEEP_AUTO)) deleteEnquiryBackup(old.name);
  return { name, kind, createdAt, createdBy, size: fs.statSync(full).size, count };
}

export function listEnquiryBackups(): EnquiryBackupInfo[] {
  if (!fs.existsSync(backupDir())) return [];
  return fs.readdirSync(backupDir())
    .filter((f) => ENQUIRY_BACKUP_NAME.test(f))
    .map((name) => {
      const full = path.join(backupDir(), name);
      const st = fs.statSync(full);
      let meta: any = {};
      try { meta = JSON.parse(fs.readFileSync(`${full}.json`, 'utf8')); } catch { /* no details */ }
      return { name, kind: (name.startsWith('enq-auto') ? 'auto' : 'manual') as 'auto' | 'manual', createdAt: meta.createdAt ?? st.mtime.toISOString(), createdBy: meta.createdBy ?? null, size: st.size, count: meta.count ?? 0 };
    })
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export function enquiryBackupPath(name: string): string {
  if (!ENQUIRY_BACKUP_NAME.test(name) || name !== path.basename(name)) throw notFound('Backup');
  const full = path.join(backupDir(), name);
  if (!fs.existsSync(full)) throw notFound('Backup');
  return full;
}

export function deleteEnquiryBackup(name: string) {
  const full = enquiryBackupPath(name);
  fs.rmSync(full, { force: true });
  fs.rmSync(`${full}.json`, { force: true });
}

/** A backup every night without anyone remembering: checked hourly, taken when the newest is over 24 hours old. */
export function registerBackupJobs() {
  registerRecurring('backup.auto', 3600, async () => {
    if (config.isTest) return;
    const newest = listBackups()[0];
    if (newest && Date.now() - new Date(newest.createdAt).getTime() < 24 * 3600_000) return;
    try {
      await createBackup('auto', null);
      await createEnquiryBackup('auto', null); // the enquiries Excel sheet too
      log.info('automatic backup saved');
    } catch (e) {
      log.error('automatic backup failed', { error: (e as Error).message });
    }
  });
}
