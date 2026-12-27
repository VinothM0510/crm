import crypto from 'crypto';
import { db } from '../../db/knex';
import { config } from '../../config';
import { sha256, escapeHtml } from '../../core/util';
import { queueEmail } from '../email/email.service';

export const OTP_MAX_ATTEMPTS = 5;

// The code itself is never stored: only a keyed hash (user + secret + code).
function otpHash(userId: number, otp: string): string {
  return sha256(`${config.JWT_ACCESS_SECRET}:otp:${userId}:${otp}`);
}

interface OtpUser { id: number; name: string; email: string }

/** Creates a fresh 6-digit code for the user, replaces older codes and emails it. */
export async function issueResetOtp(
  user: OtpUser,
  opts: { minutes: number; reason: 'forgot' | 'admin' | 'invite'; cooldownSeconds?: number },
): Promise<boolean> {
  if (opts.cooldownSeconds) {
    const last = await db('password_resets').where({ user_id: user.id }).orderBy('id', 'desc').first();
    if (last && Date.now() - new Date(last.created_at).getTime() < opts.cooldownSeconds * 1000) return false;
  }
  const otp = String(crypto.randomInt(100000, 1000000));
  await db.transaction(async (trx) => {
    await trx('password_resets').where({ user_id: user.id }).del();
    await trx('password_resets').insert({
      user_id: user.id,
      token_hash: otpHash(user.id, otp),
      expires_at: new Date(Date.now() + opts.minutes * 60_000),
      attempts: 0,
    });
  });
  const link = `${config.APP_URL}/reset-password?email=${encodeURIComponent(user.email)}`;
  const intro = opts.reason === 'invite'
    ? 'An account was created for you in the CRM. Set your own password to start.'
    : opts.reason === 'admin'
      ? 'An administrator asked you to set a new password.'
      : 'We got a request to reset your password.';
  await queueEmail({
    to: user.email,
    subject: `Your CRM code: ${otp}`,
    bodyHtml:
      `<p>Hi ${escapeHtml(user.name)},</p><p>${intro} Your one-time code is:</p>` +
      `<p style="font-size:28px;font-weight:700;letter-spacing:6px">${otp}</p>` +
      `<p>It is valid for ${opts.minutes >= 120 ? `${Math.round(opts.minutes / 60)} hours` : `${opts.minutes} minutes`}. Enter it on <a href="${escapeHtml(link)}">the reset page</a> with your new password.</p>` +
      `<p>If you did not ask for this, ignore this email. Never share this code with anyone.</p>`,
    kind: 'password_reset',
  });
  return true;
}

/** Returns the reset row id if the code is right, otherwise null (counts wrong tries). */
export async function checkResetOtp(userId: number, otp: string): Promise<number | null> {
  const row = await db('password_resets').where({ user_id: userId }).whereNull('used_at').orderBy('id', 'desc').first();
  if (!row || new Date(row.expires_at) < new Date() || row.attempts >= OTP_MAX_ATTEMPTS) return null;
  const a = Buffer.from(otpHash(userId, otp));
  const b = Buffer.from(String(row.token_hash));
  if (a.length === b.length && crypto.timingSafeEqual(a, b)) return row.id;
  await db('password_resets').where({ id: row.id }).increment('attempts', 1);
  return null;
}
