import { Router } from 'express';
import { asyncHandler, getAuth, requirePerm, requirePage } from '../../core/context';
import { audit } from '../../core/audit';
import { db } from '../../db/knex';
import {
  backupDir, backupPath, createBackup, deleteBackup, listBackups,
  buildEnquiriesWorkbook, createEnquiryBackup, deleteEnquiryBackup, enquiryBackupPath, listEnquiryBackups,
} from './backup.service';

export const backupRouter = Router();

// People who were not given the Database backup page cannot use any of these, even with the settings permission.
backupRouter.use(['/backups', '/enquiry-backups'], requirePage('backup'));

const who = async (userId: number) => (await db('users').where({ id: userId }).first('name'))?.name ?? null;

/** Everything in a backup is every customer's data, so only people who manage settings (Admin, Super Admin) may use these. */
backupRouter.get(
  '/backups',
  requirePerm('settings:manage'),
  asyncHandler(async (_req, res) => {
    const enquiries = Number(((await db('enquiries').count({ c: '*' }).first()) as any).c);
    res.json({ data: listBackups(), meta: { folder: backupDir(), automatic: 'every 24 hours, newest 30 kept', enquiries } });
  }),
);

backupRouter.post(
  '/backups',
  requirePerm('settings:manage'),
  asyncHandler(async (req, res) => {
    const auth = getAuth(req);
    const made = await createBackup('manual', await who(auth.userId));
    await audit(auth, 'backup.create', 'backup', null, null, { name: made.name, size: made.size });
    res.status(201).json({ data: made });
  }),
);

backupRouter.get(
  '/backups/:name/download',
  requirePerm('settings:manage'),
  asyncHandler(async (req, res) => {
    const auth = getAuth(req);
    const full = backupPath(String(req.params.name));
    await audit(auth, 'backup.download', 'backup', null, null, { name: req.params.name });
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.download(full, String(req.params.name));
  }),
);

backupRouter.delete(
  '/backups/:name',
  requirePerm('settings:manage'),
  asyncHandler(async (req, res) => {
    const auth = getAuth(req);
    deleteBackup(String(req.params.name));
    await audit(auth, 'backup.delete', 'backup', null, { name: req.params.name }, null);
    res.json({ data: { ok: true } });
  }),
);

// ------------------------------------------------------------------ enquiries as Excel
/** Download a fresh Excel sheet of every enquiry right now (nothing is saved on the server). */
backupRouter.get(
  '/backups/export/enquiries',
  requirePerm('settings:manage'),
  asyncHandler(async (req, res) => {
    const auth = getAuth(req);
    const { workbook, count } = await buildEnquiriesWorkbook();
    await audit(auth, 'enquiries.export', 'enquiry', null, null, { count });
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="enquiries_${new Date().toISOString().slice(0, 10)}.xlsx"`);
    await workbook.xlsx.write(res);
    res.end();
  }),
);

/** Saved enquiry backups (Excel files kept in the Backups folder), same idea as the full backups. */
backupRouter.get(
  '/enquiry-backups',
  requirePerm('settings:manage'),
  asyncHandler(async (_req, res) => {
    res.json({ data: listEnquiryBackups() });
  }),
);

backupRouter.post(
  '/enquiry-backups',
  requirePerm('settings:manage'),
  asyncHandler(async (req, res) => {
    const auth = getAuth(req);
    const made = await createEnquiryBackup('manual', await who(auth.userId));
    await audit(auth, 'enquiries.backup', 'enquiry', null, null, { name: made.name, count: made.count });
    res.status(201).json({ data: made });
  }),
);

backupRouter.get(
  '/enquiry-backups/:name/download',
  requirePerm('settings:manage'),
  asyncHandler(async (req, res) => {
    const auth = getAuth(req);
    const full = enquiryBackupPath(String(req.params.name));
    await audit(auth, 'enquiries.backup.download', 'enquiry', null, null, { name: req.params.name });
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.download(full, String(req.params.name));
  }),
);

backupRouter.delete(
  '/enquiry-backups/:name',
  requirePerm('settings:manage'),
  asyncHandler(async (req, res) => {
    const auth = getAuth(req);
    deleteEnquiryBackup(String(req.params.name));
    await audit(auth, 'enquiries.backup.delete', 'enquiry', null, { name: req.params.name }, null);
    res.json({ data: { ok: true } });
  }),
);

