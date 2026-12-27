import { db } from '../../db/knex';
import { parseJson } from '../../core/util';
import { queueEmail } from './email.service';
import { escapeHtml } from '../../core/util';
import { config } from '../../config';

export interface NotifyInput {
  userId: number;
  type: string;
  title: string;
  body?: string | null;
  link?: string | null;
  /** also send an email copy (respects the user's notification preferences) */
  email?: boolean;
}

export async function notify(n: NotifyInput) {
  await db('notifications').insert({
    user_id: n.userId,
    type: n.type,
    title: n.title.slice(0, 255),
    body: n.body ? n.body.slice(0, 500) : null,
    link: n.link ?? null,
  });
  if (!n.email) return;
  const user = await db('users').where({ id: n.userId, is_active: 1 }).whereNull('deleted_at').first();
  if (!user) return;
  const prefs = parseJson<{ email?: boolean }>(user.notification_prefs, {}) ?? {};
  if (prefs.email === false) return;
  const url = n.link ? `${config.APP_URL}${n.link}` : config.APP_URL;
  await queueEmail({
    to: user.email,
    subject: n.title,
    bodyHtml: `<p>${escapeHtml(n.body ?? n.title)}</p><p><a href="${escapeHtml(url)}">Open in CRM</a></p>`,
    kind: `notify.${n.type}`,
  });
}

/** Active users holding a manager-level role (leads:assign) - used for escalations and unassigned alerts. */
export async function managerIds(): Promise<number[]> {
  const rows = await db('users as u')
    .join('role_permissions as rp', 'rp.role_id', 'u.role_id')
    .join('permissions as p', 'p.id', 'rp.permission_id')
    .where('p.perm_key', 'leads:assign')
    .where('u.is_active', 1)
    .whereNull('u.deleted_at')
    .distinct('u.id');
  return rows.map((r: any) => r.id);
}
