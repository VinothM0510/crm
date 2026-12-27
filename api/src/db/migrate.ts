import fs from 'fs';
import path from 'path';
import mysql from 'mysql2/promise';
import { config } from '../config';

/**
 * Minimal, version-controlled SQL migration runner.
 * Applies migrations/*.sql in filename order, once each, tracked in `schema_migrations`.
 * Statements are separated by a ";" at end of line followed by a blank/new statement.
 */
export async function migrate(dbName = config.DB_NAME, silent = false): Promise<string[]> {
  const admin = await mysql.createConnection({
    host: config.DB_HOST,
    port: config.DB_PORT,
    user: config.DB_USER,
    password: config.DB_PASSWORD,
    multipleStatements: false,
  });
  await admin.query(
    `CREATE DATABASE IF NOT EXISTS \`${dbName}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`,
  );
  await admin.end();

  const conn = await mysql.createConnection({
    host: config.DB_HOST,
    port: config.DB_PORT,
    user: config.DB_USER,
    password: config.DB_PASSWORD,
    database: dbName,
    multipleStatements: false,
  });
  await conn.query(
    `CREATE TABLE IF NOT EXISTS schema_migrations (
       name VARCHAR(190) NOT NULL PRIMARY KEY,
       applied_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
     ) ENGINE=InnoDB`,
  );
  const [rows] = await conn.query<any[]>('SELECT name FROM schema_migrations');
  const applied = new Set(rows.map((r) => r.name));

  const dir = path.resolve(__dirname, '../../migrations');
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).sort();
  const ran: string[] = [];

  for (const file of files) {
    if (applied.has(file)) continue;
    const sql = fs.readFileSync(path.join(dir, file), 'utf8');
    const statements = splitSql(sql);
    if (!silent) console.log(`Applying ${file} (${statements.length} statements)`);
    for (const stmt of statements) {
      try {
        await conn.query(stmt);
      } catch (err: any) {
        console.error(`Migration ${file} failed on statement:\n${stmt.slice(0, 300)}\n`);
        await conn.end();
        throw err;
      }
    }
    await conn.query('INSERT INTO schema_migrations (name) VALUES (?)', [file]);
    ran.push(file);
  }
  await conn.end();
  if (!silent) console.log(ran.length ? `Applied ${ran.length} migration(s).` : 'Database is up to date.');
  return ran;
}

function splitSql(sql: string): string[] {
  const noComments = sql
    .split('\n')
    .filter((l) => !l.trim().startsWith('--'))
    .join('\n');
  return noComments
    .split(/;\s*(?:\r?\n|$)/)
    .map((s) => s.trim())
    .filter(Boolean);
}

if (require.main === module) {
  migrate().then(
    () => process.exit(0),
    (e) => {
      console.error(e);
      process.exit(1);
    },
  );
}
