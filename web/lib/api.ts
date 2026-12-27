/**
 * Thin API client. The browser calls /api/v1 on the same origin (Next proxies to the CRM API).
 * - Access token lives in memory only; the refresh token is an httpOnly cookie.
 * - On a 401 the client refreshes once (single-flight) and retries the request.
 */
export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string, public details?: any) {
    super(message);
  }
  /** field -> message map from a VALIDATION_ERROR */
  get fieldErrors(): Record<string, string> {
    if (this.code !== 'VALIDATION_ERROR' || !Array.isArray(this.details)) return {};
    return Object.fromEntries(this.details.map((d: any) => [d.path, d.message]));
  }
}

let accessToken: string | null = null;
let refreshing: Promise<string | null> | null = null;
let onAuthLost: (() => void) | null = null;

export const setAccessToken = (t: string | null) => { accessToken = t; };
export const getAccessToken = () => accessToken;
export const setAuthLostHandler = (fn: (() => void) | null) => { onAuthLost = fn; };

const BASE = '/api/v1';

export async function refreshSession(): Promise<{ accessToken: string; user: any } | null> {
  const res = await fetch(`${BASE}/auth/refresh`, { method: 'POST', credentials: 'same-origin' });
  if (!res.ok) return null;
  const json = await res.json();
  accessToken = json.data.accessToken;
  return json.data;
}

async function refreshOnce(): Promise<string | null> {
  if (!refreshing) {
    refreshing = refreshSession()
      .then((d) => d?.accessToken ?? null)
      .catch(() => null)
      .finally(() => { refreshing = null; });
  }
  return refreshing;
}

type Query = Record<string, string | number | boolean | null | undefined | Array<string | number>>;

export function qs(params?: Query): string {
  if (!params) return '';
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null || v === '' || v === false) continue;
    sp.set(k, Array.isArray(v) ? v.join(',') : String(v));
  }
  const s = sp.toString();
  return s ? `?${s}` : '';
}

async function request<T>(method: string, path: string, body?: unknown, opts: { raw?: boolean; form?: FormData } = {}, retry = true): Promise<T> {
  const headers: Record<string, string> = {};
  if (accessToken) headers.Authorization = `Bearer ${accessToken}`;
  let payload: BodyInit | undefined;
  if (opts.form) payload = opts.form;
  else if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  const res = await fetch(`${BASE}${path}`, { method, headers, body: payload, credentials: 'same-origin' });

  if (res.status === 401 && retry && !path.startsWith('/auth/login')) {
    const t = await refreshOnce();
    if (t) return request<T>(method, path, body, opts, false);
    onAuthLost?.();
  }
  if (opts.raw) {
    if (!res.ok) throw await toError(res);
    return res as unknown as T;
  }
  if (!res.ok) throw await toError(res);
  return (await res.json()) as T;
}

async function toError(res: Response): Promise<ApiError> {
  try {
    const j = await res.json();
    return new ApiError(res.status, j?.error?.code ?? 'ERROR', j?.error?.message ?? res.statusText, j?.error?.details);
  } catch {
    return new ApiError(res.status, 'ERROR', res.statusText || 'Request failed');
  }
}

export const api = {
  get: <T = any>(path: string, params?: Query) => request<T>('GET', path + qs(params)),
  post: <T = any>(path: string, body?: unknown) => request<T>('POST', path, body ?? {}),
  patch: <T = any>(path: string, body?: unknown) => request<T>('PATCH', path, body ?? {}),
  put: <T = any>(path: string, body?: unknown) => request<T>('PUT', path, body ?? {}),
  del: <T = any>(path: string) => request<T>('DELETE', path),
  upload: <T = any>(path: string, form: FormData) => request<T>('POST', path, undefined, { form }),
  /** Fetch a file with the auth header and return it as a Blob (for showing photos on screen). */
  async blob(path: string): Promise<Blob> {
    const res = await request<Response>('GET', path, undefined, { raw: true });
    return res.blob();
  },
  /** Download a file (xlsx/csv/attachment) with the auth header, then trigger a browser save. */
  async download(method: 'GET' | 'POST', path: string, body?: unknown, fallbackName = 'download') {
    const res = await request<Response>(method, path, body, { raw: true });
    const blob = await res.blob();
    const cd = res.headers.get('content-disposition') ?? '';
    const m = /filename\*?=(?:UTF-8'')?"?([^";]+)"?/i.exec(cd);
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = m ? decodeURIComponent(m[1]) : fallbackName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  },
};

export type Page<T> = { data: T[]; meta: { page: number; limit: number; total: number } };
