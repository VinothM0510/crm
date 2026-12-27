import crypto from 'crypto';
import { config } from '../../config';

/** Stateless, signed unsubscribe links. Templates can place one with {{unsubscribe_link}}. */
const sign = (id: number) => crypto.createHmac('sha256', config.JWT_ACCESS_SECRET).update(`unsub:${id}`).digest('hex').slice(0, 32);

export const unsubscribeToken = (contactId: number) => `${contactId}.${sign(contactId)}`;

export function verifyUnsubscribeToken(token: string): number | null {
  const [id, sig] = String(token).split('.');
  const n = Number(id);
  if (!Number.isInteger(n) || !sig) return null;
  const expected = sign(n);
  return sig.length === expected.length && crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected)) ? n : null;
}

export const unsubscribeUrl = (contactId: number) => `${config.PUBLIC_API_URL.replace(/\/$/, '')}/api/v1/public/unsubscribe?t=${unsubscribeToken(contactId)}`;
