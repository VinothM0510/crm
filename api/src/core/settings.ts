import { db } from '../db/knex';
import { parseJson, toJson } from './util';

const cache = new Map<string, { value: unknown; at: number }>();
const TTL = 30_000;

export const SETTING_DEFAULTS: Record<string, unknown> = {
  company: { name: 'My Company', website: '', supportEmail: '', timezone: 'Asia/Kolkata', currency: 'INR' },
  business_hours: { start: '09:30', end: '18:30', days: [1, 2, 3, 4, 5] },
  email: { fromName: 'Website CRM', replyTo: '' },
  leads: { highValueThreshold: 500000, defaultCountry: 'IN', privacyPolicyVersion: 'v1' },
};

export async function getSetting<T = any>(key: string): Promise<T> {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL) return hit.value as T;
  const row = await db('settings').where({ setting_key: key }).first();
  const stored = row ? parseJson<any>(row.value, null) : null;
  const def = SETTING_DEFAULTS[key];
  const value = (stored && typeof stored === 'object' && def && typeof def === 'object' ? { ...(def as object), ...stored } : stored ?? def) as T;
  cache.set(key, { value, at: Date.now() });
  return value;
}

export async function setSetting(key: string, value: unknown, userId: number | null) {
  const json = toJson(value);
  const exists = await db('settings').where({ setting_key: key }).first();
  if (exists) await db('settings').where({ setting_key: key }).update({ value: json, updated_by: userId });
  else await db('settings').insert({ setting_key: key, value: json, updated_by: userId });
  cache.delete(key);
}

export const clearSettingsCache = () => cache.clear();
