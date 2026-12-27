import crypto from 'crypto';
import { parsePhoneNumberFromString, CountryCode } from 'libphonenumber-js';

export const uuid = () => crypto.randomUUID();
export const sha256 = (s: string) => crypto.createHash('sha256').update(s).digest('hex');
export const randomToken = (bytes = 32) => crypto.randomBytes(bytes).toString('base64url');

/** MySQL returns JSON columns parsed, MariaDB returns them as strings. Handle both. */
export function parseJson<T = any>(v: unknown, fallback: T | null = null): T | null {
  if (v === null || v === undefined) return fallback;
  if (typeof v === 'string') {
    try {
      return JSON.parse(v) as T;
    } catch {
      return fallback;
    }
  }
  return v as T;
}

export const toJson = (v: unknown) => (v === undefined || v === null ? null : JSON.stringify(v));

export const normalizeEmail = (e?: string | null) => {
  const v = (e ?? '').trim().toLowerCase();
  return v || null;
};

/** Convert to E.164 using an optional default country (ISO alpha-2). Returns null if unparseable. */
export function toE164(raw?: string | null, defaultCountry?: string | null): string | null {
  const v = (raw ?? '').trim();
  if (!v) return null;
  const country = (defaultCountry && defaultCountry.length === 2 ? defaultCountry.toUpperCase() : 'IN') as CountryCode;
  const parsed = parsePhoneNumberFromString(v, country);
  return parsed && parsed.isPossible() ? parsed.number : null;
}

/** Truncate IPs for privacy: a.b.c.0 for IPv4, first 4 hextets for IPv6. */
export function truncateIp(ip?: string | null): string | null {
  if (!ip) return null;
  const clean = ip.replace(/^::ffff:/, '');
  if (clean.includes('.')) {
    const p = clean.split('.');
    return p.length === 4 ? `${p[0]}.${p[1]}.${p[2]}.0` : clean;
  }
  return clean.split(':').slice(0, 4).join(':') + '::';
}

export function deviceType(ua?: string | null): string {
  const s = (ua ?? '').toLowerCase();
  if (!s) return 'unknown';
  if (/ipad|tablet/.test(s)) return 'tablet';
  if (/mobi|android|iphone/.test(s)) return 'mobile';
  return 'desktop';
}

const FREE_MAIL = new Set([
  'gmail.com', 'yahoo.com', 'outlook.com', 'hotmail.com', 'icloud.com', 'live.com', 'proton.me',
  'protonmail.com', 'aol.com', 'rediffmail.com', 'yahoo.in', 'msn.com', 'me.com',
]);
export function businessDomainFromEmail(email?: string | null): string | null {
  const d = (email ?? '').split('@')[1]?.toLowerCase();
  return d && !FREE_MAIL.has(d) ? d : null;
}
export function domainFromUrl(url?: string | null): string | null {
  if (!url) return null;
  try {
    const u = new URL(/^https?:\/\//i.test(url) ? url : `https://${url}`);
    return u.hostname.replace(/^www\./, '').toLowerCase();
  } catch {
    return null;
  }
}

export function splitName(full?: string | null): { first: string; last: string | null } {
  const parts = (full ?? '').trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return { first: 'Unknown', last: null };
  return { first: parts[0], last: parts.length > 1 ? parts.slice(1).join(' ') : null };
}

export const fullName = (c: { first_name?: string | null; last_name?: string | null }) =>
  [c.first_name, c.last_name].filter(Boolean).join(' ').trim();

export function pick<T extends object, K extends keyof T>(obj: T, keys: K[]): Pick<T, K> {
  const out = {} as Pick<T, K>;
  for (const k of keys) if (obj[k] !== undefined) out[k] = obj[k];
  return out;
}

export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
}

/** Escape LIKE wildcards in user-supplied search terms. */
export const likeEscape = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);

/** Convert a JS Date / ISO string to a MySQL-friendly Date or null. */
export function toDate(v: unknown): Date | null {
  if (!v) return null;
  const d = v instanceof Date ? v : new Date(String(v));
  return isNaN(d.getTime()) ? null : d;
}
