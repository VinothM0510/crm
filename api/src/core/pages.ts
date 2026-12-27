import { Scope } from './permissions';

/**
 * The pages in the CRM menu. Every role has its own pages by default. On the Users screen an admin can untick some of them for a person,
 * and a Super Admin can also tick pages the role does not have (extra access).
 * - `perms`: every permission the page uses. A page that is not ticked loses the permissions no ticked page uses,
 *   so the server refuses those requests too, not only the menu.
 * - `need`: what a role must have (any one) to have the page by default.
 * - `grant`: what a Super Admin hands over when they give the page as EXTRA access to a role that does not have it.
 */
export const PAGES: Array<{ key: string; label: string; perms: string[]; need: string[]; grant: Record<string, Scope> }> = [
  { key: 'dashboard', label: 'Dashboard', perms: ['dashboard:view', 'leads:view', 'enquiries:view'], need: ['dashboard:view'], grant: { 'dashboard:view': 'own' } },
  { key: 'leads', label: 'All leads', perms: ['leads:view'], need: ['leads:view'], grant: { 'leads:view': 'own' } },
  { key: 'sales', label: 'Sales', perms: ['leads:view'], need: ['leads:view'], grant: { 'leads:view': 'own' } },
  { key: 'enquiries', label: 'Enquiries', perms: ['enquiries:view'], need: ['enquiries:view'], grant: { 'enquiries:view': 'all' } },
  { key: 'products', label: 'Products', perms: ['leads:view'], need: ['leads:view'], grant: { 'leads:view': 'own' } },
  { key: 'campaigns', label: 'Email campaigns', perms: ['campaigns:manage'], need: ['campaigns:manage'], grant: { 'campaigns:manage': 'all' } },
  { key: 'emailLog', label: 'Email log', perms: ['emails:send', 'templates:manage'], need: ['emails:send', 'templates:manage'], grant: { 'emails:send': 'all' } },
  { key: 'templates', label: 'Templates', perms: ['templates:view', 'templates:manage'], need: ['templates:view', 'templates:manage'], grant: { 'templates:view': 'all' } },
  { key: 'forms', label: 'Website forms & API keys', perms: ['settings:manage'], need: ['settings:manage'], grant: { 'settings:manage': 'all' } },
  { key: 'company', label: 'Company & email', perms: ['settings:manage'], need: ['settings:manage'], grant: { 'settings:manage': 'all' } },
  { key: 'users', label: 'Users', perms: ['users:manage'], need: ['users:manage'], grant: { 'users:manage': 'all' } },
  { key: 'backup', label: 'Database backup', perms: ['settings:manage'], need: ['settings:manage'], grant: { 'settings:manage': 'all' } },
];

export const PAGE_KEYS = PAGES.map((p) => p.key);

/** Does the role have this page by default? */
export const roleHasPage = (rolePerms: Record<string, Scope>, page: string) => {
  const p = PAGES.find((x) => x.key === page);
  return !!p && p.need.some((k) => k in rolePerms);
};

/** Pages in the list that the role does not have by default (= extra access). */
export const extraPages = (rolePerms: Record<string, Scope>, pageAccess: string[] | null) =>
  (pageAccess ?? []).filter((k) => !roleHasPage(rolePerms, k));

/** Normalise what is stored: only known page keys; empty or missing = the role's own pages (null). */
export function cleanPageAccess(v: unknown): string[] | null {
  if (!Array.isArray(v)) return null;
  const keys = [...new Set(v.filter((k): k is string => typeof k === 'string' && PAGE_KEYS.includes(k)))];
  return keys.length ? keys : null;
}

/** The pages a role has by default. */
export const rolePages = (rolePerms: Record<string, Scope>) => PAGES.filter((p) => roleHasPage(rolePerms, p.key)).map((p) => p.key);

/**
 * Every page the person can open. `list` is what an admin ticked on the Users screen; null = the role's own pages.
 * A ticked list is exact: role pages that were unticked are hidden, pages ticked that the role lacks are EXTRA access.
 */
export function effectivePages(rolePerms: Record<string, Scope>, list: string[] | null, roleName: string): string[] {
  if (roleName === 'Super Admin') return PAGE_KEYS;
  return list ? PAGES.filter((p) => list.includes(p.key)).map((p) => p.key) : rolePages(rolePerms);
}

/** The person's permissions: the role's, minus what only unticked pages use, plus what extra pages need. */
export function withPageAccess(perms: Record<string, Scope>, list: string[] | null, roleName: string): Record<string, Scope> {
  if (!list || roleName === 'Super Admin') return perms;
  const covered = new Set(PAGES.flatMap((p) => p.perms));
  const keep = new Set(PAGES.filter((p) => list.includes(p.key)).flatMap((p) => p.perms));
  const out: Record<string, Scope> = Object.fromEntries(Object.entries(perms).filter(([k]) => !covered.has(k) || keep.has(k)));
  for (const p of PAGES) {
    if (!list.includes(p.key) || roleHasPage(perms, p.key)) continue;
    for (const [k, scope] of Object.entries(p.grant)) if (!(k in out)) out[k] = scope;
  }
  return out;
}