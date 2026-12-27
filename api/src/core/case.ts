/**
 * The database uses snake_case, the API speaks camelCase. Responses are converted centrally so route
 * handlers can return rows straight from knex. JSON columns are parsed here too, because MariaDB returns
 * them as strings while MySQL 8 returns objects.
 */
const JSON_COLUMNS = new Set([
  'raw_payload', 'metadata', 'conditions', 'filters', 'columns', 'business_hours', 'working_hours', 'options',
  'variables', 'before_data', 'after_data', 'mapping', 'error_report', 'payload', 'allowed_origins',
  'notification_prefs', 'value_json',
]);

const camel = (s: string) => s.replace(/_([a-z0-9])/g, (_m, c: string) => c.toUpperCase());

function isPlain(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && Object.getPrototypeOf(v) === Object.prototype;
}

export function camelize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(camelize);
  if (!isPlain(value)) return value;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) {
    if (JSON_COLUMNS.has(k)) {
      let parsed: unknown = v;
      if (typeof v === 'string' && /^[\[{]/.test(v.trim())) {
        try {
          parsed = JSON.parse(v);
        } catch {
          parsed = v;
        }
      }
      out[camel(k)] = parsed; // contents are user data: keep verbatim
    } else {
      out[camel(k)] = camelize(v);
    }
  }
  return out;
}

const snake = (s: string) => s.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);

/** Convert a validated camelCase body into DB columns. Booleans become 0/1; undefined keys are dropped. */
export function toDb(obj: Record<string, unknown>, jsonKeys: string[] = []): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined) continue;
    const col = snake(k);
    if (typeof v === 'boolean') out[col] = v ? 1 : 0;
    else if (jsonKeys.includes(k) || jsonKeys.includes(col)) out[col] = v === null ? null : JSON.stringify(v);
    else out[col] = v;
  }
  return out;
}
