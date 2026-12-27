// Voice command understanding for the CRM. Pure functions, no network: the screen code does the rest.
// It understands simple English sentences by keywords (it is not a language model).

export type Command =
  | { type: 'navigate'; href: string; label: string; when?: Period | null }
  /** "apply today filter": a date filter for the page that is open (or was opened by the step before). */
  | { type: 'filter'; when: Period }
  /** "open his details" / "open krishna details" / "the second one": open one lead's own page. */
  | { type: 'detail'; query: string | null; pick: number | null }
  | { type: 'leads'; when: Period | null; product: string | null }
  | { type: 'find'; query: string }
  | { type: 'count'; when: Period | null; product: string | null }
  | { type: 'report'; topic: Topic; when: Period | null; product: string | null }
  | { type: 'send'; template: string; person: string }
  | { type: 'create_user'; rest: string }
  | { type: 'create_lead'; rest: string }
  | { type: 'yes' }
  | { type: 'no' }
  | { type: 'help' }
  | { type: 'unknown'; text: string };

export type Period = 'today' | 'yesterday' | 'week' | 'month' | 'lastMonth' | 'year';
export type Topic = 'payments' | 'bookings' | 'visits' | 'followups' | 'pending';

export interface VoicePage { href: string; label: string; words: string[]; page?: string; perm?: string[] }

/** Pages that can be opened by voice. `page` / `perm` mirror the menu so nobody can open a page they cannot see. */
export const VOICE_PAGES: VoicePage[] = [
  { href: '/', label: 'Dashboard', words: ['dashboard', 'home'], page: 'dashboard', perm: ['dashboard:view'] },
  { href: '/leads/new', label: 'Add lead', words: ['add lead', 'new lead', 'create lead', 'add a lead', 'add new lead'], perm: ['leads:create'] },
  { href: '/leads', label: 'All leads', words: ['all leads', 'leads', 'lead list', 'lead'], page: 'leads', perm: ['leads:view'] },
  { href: '/sales/money', label: 'Money', words: ['money', 'amounts', 'collections', 'payments', 'payment', 'invoices', 'invoice'], page: 'sales', perm: ['leads:view'] },
  { href: '/sales', label: 'Sales', words: ['sales', 'bookings', 'booking', 'site visits', 'site visit', 'sitevisit'], page: 'sales', perm: ['leads:view'] },
  { href: '/enquiries', label: 'Enquiries', words: ['enquiries', 'enquiry', 'inquiries', 'inquiry'], page: 'enquiries', perm: ['enquiries:view'] },
  { href: '/products', label: 'Products', words: ['products', 'product', 'projects'], page: 'products', perm: ['leads:view'] },
  { href: '/communication/campaigns', label: 'Email campaigns', words: ['email campaigns', 'email campaign', 'campaigns', 'campaign'], page: 'campaigns', perm: ['campaigns:manage'] },
  { href: '/communication/templates', label: 'Email templates', words: ['email templates', 'email template', 'templates', 'template'], page: 'templates', perm: ['templates:view', 'templates:manage'] },
  { href: '/communication', label: 'Email log', words: ['email log', 'email history', 'sent emails', 'emails'], page: 'emailLog', perm: ['emails:send', 'templates:manage'] },
  { href: '/settings/forms', label: 'Website forms & API keys', words: ['website forms', 'website form', 'forms', 'api keys', 'api key', 'api'], page: 'forms', perm: ['settings:manage'] },
  { href: '/settings/company', label: 'Company & email settings', words: ['company settings', 'company', 'email settings', 'settings'], page: 'company', perm: ['settings:manage'] },
  { href: '/settings/users', label: 'Users', words: ['users', 'user', 'staff', 'team'], page: 'users', perm: ['users:manage'] },
  { href: '/settings/backup', label: 'Database backup', words: ['database backup', 'data backup', 'backups', 'backup'], page: 'backup', perm: ['settings:manage'] },
  { href: '/profile', label: 'My profile', words: ['my profile', 'profile'] },
];

export const EXAMPLES = [
  'Open leads',
  'Open sales and apply today filter',
  'Find Ravi and open his details',
  'Show today\u2019s enquiries',
  'Show this month enquiries for Project 3',
  'Find Ravi',
  'Open email templates',
  'Send welcome template to Ravi',
  'Create user',
  'Add lead',
];

const FILLER = /\b(please|kindly|can you|could you|will you|just|me|the|a|an|my|to the|page|menu|screen|tab|section)\b/g;

export function normalize(text: string): string {
  return text.toLowerCase().replace(/[\u2019']/g, '').replace(/[^a-z0-9@.\s-]/g, ' ').replace(/\s+/g, ' ').trim();
}

/** Words the microphone often writes wrongly -> the word we know ("encore" is "enquiries"). */
const HEARD: Array<[RegExp, string]> = [
  [/\b(encore|encores|encour|enquiry|enquiries|enquires|inquiry|inquiries|inquires|en quiry|in query|in queries|a query|queries|enquiring|inquiring|encourage|enquire)\b/g, 'enquiries'],
  [/\b(leeds|lids|leed|leaders)\b/g, 'leads'],
  [/\b(sale|sails|cells)\b/g, 'sales'],
  [/\b(dash board|dashbord|dash bored)\b/g, 'dashboard'],
  [/\b(templet|templets|template s|temple|temples)\b/g, 'templates'],
  [/\b(back up|backup s)\b/g, 'backup'],
  [/\b(played|payed|paid up|paying|pade|pay)\b/g, 'paid'],
  [/\b(follow up|follow ups|followup|followups|follow-up|follow-ups)\b/g, 'followups'],
  [/\b(site visit|site visits|sight visit|sight visits|side visit|side visits)\b/g, 'sitevisit'],
  [/\b(booked|booking|bookings)\b/g, 'bookings'],
];const fixHeard = (t: string) => HEARD.reduce((s, [re, to]) => s.replace(re, to), t);

const tidy = (s: string) => s.replace(FILLER, ' ').replace(/\s+/g, ' ').trim();

function periodOf(t: string): Period | null {
  if (/\btoday\b|\btodays\b/.test(t)) return 'today';
  if (/\byesterday\b/.test(t)) return 'yesterday';
  if (/\b(last|previous|past) month\b/.test(t)) return 'lastMonth';
  if (/\bthis week\b|\bweek\b/.test(t)) return 'week';
  if (/\bthis month\b|\bmonth\b|\bmonthly\b/.test(t)) return 'month';
  if (/\bthis year\b|\byear\b|\byearly\b/.test(t)) return 'year';
  return null;
}
const PERIOD_WORDS = /\b(today|todays|yesterday|this week|week|this month|last month|previous month|past month|month|monthly|this year|year|yearly)\b/g;

/** Start and end of the period in the browser's own time. */
export function periodRange(p: Period, now = new Date()): { from: Date; to: Date } {
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const day = 86_400_000;
  if (p === 'today') return { from: start, to: new Date(start.getTime() + day - 1) };
  if (p === 'yesterday') return { from: new Date(start.getTime() - day), to: new Date(start.getTime() - 1) };
  if (p === 'week') {
    const back = (start.getDay() + 6) % 7; // week starts Monday
    return { from: new Date(start.getTime() - back * day), to: new Date(start.getTime() + day - 1) };
  }
  if (p === 'lastMonth') return { from: new Date(now.getFullYear(), now.getMonth() - 1, 1), to: new Date(new Date(now.getFullYear(), now.getMonth(), 1).getTime() - 1) };
  if (p === 'year') return { from: new Date(now.getFullYear(), 0, 1), to: new Date(start.getTime() + day - 1) };
  return { from: new Date(now.getFullYear(), now.getMonth(), 1), to: new Date(start.getTime() + day - 1) };
}

export const periodLabel: Record<Period, string> = { today: 'today', yesterday: 'yesterday', week: 'this week', month: 'this month', lastMonth: 'last month', year: 'this year' };

/** The Sales, Money and Dashboard pages only offer these periods (see lib/period.ts). */
export const SALES_PERIOD: Partial<Record<Period, string>> = { today: 'today', month: 'month', lastMonth: 'last', year: 'year' };

/**
 * Splits one sentence into steps: "open leads and go into krishna and open his details" -> 3 steps.
 * Commands that carry their own details (create a user, add a lead, send an email) are kept whole,
 * because their details can themselves contain "and".
 */
export function splitSteps(raw: string): string[] {
  const whole = parseCommand(raw).type;
  if (whole === 'create_user' || whole === 'create_lead' || whole === 'send') return [raw.trim()];
  return raw
    .split(/\s*(?:[,;.]\s*)?\b(?:and then|and after that|after that|and also|then|and)\b\s*|\s*[,;]\s*/i)
    .map((s) => s.trim().replace(/^[,.\s]+|[,.\s]+$/g, ''))
    .filter(Boolean);
}

/** Best page for some words, longest matching phrase wins. */
export function findPage(words: string): VoicePage | null {
  const t = ` ${tidy(normalize(words))} `;
  let best: { page: VoicePage; len: number } | null = null;
  for (const p of VOICE_PAGES) for (const w of p.words) {
    if (t.includes(` ${w} `) && (!best || w.length > best.len)) best = { page: p, len: w.length };
  }
  return best?.page ?? null;
}

export function parseCommand(raw: string): Command {
  const t = fixHeard(normalize(raw));
  if (!t) return { type: 'unknown', text: raw };

  if (/^(yes|yeah|yep|yup|sure|ok|okay|confirm|confirmed|correct|send it|send|do it|go ahead|proceed)( please| now| it)?$/.test(t)) return { type: 'yes' };
  if (/^(no|nope|cancel|stop|dont|do not|never mind|nevermind|abort|dont send|not now)( please| it)?$/.test(t)) return { type: 'no' };
  if (/^(help|what can you do|commands|examples)\b/.test(t)) return { type: 'help' };

  // things the assistant does for you, asking for what is missing
  const mk = /^(?:create|add|make|register|new|setup|set up)\s+(?:an?\s+|new\s+)*(?:user|staff|team member|employee|sales person|salesperson)\b\s*(.*)$/.exec(t);
  if (mk) return { type: 'create_user', rest: mk[1] };
  const ml = /^(?:create|add|make|register|new|enter)\s+(?:an?\s+|new\s+)*(?:lead|leads|enquiries|enquiry|customer)\b\s*(.*)$/.exec(t);
  if (ml) return { type: 'create_lead', rest: ml[1] };

  // "send welcome template to ravi" / "send email template welcome to ravi kumar"
  let m = /^(?:send|email|mail|forward)\s+(.+?)\s+to\s+(.+)$/.exec(tidy(t));
  if (m) {
    const template = m[1].replace(/\b(email|mail|emails|template|templates|message)\b/g, ' ').replace(/\s+/g, ' ').trim();
    const person = m[2].replace(/\b(lead|leads|customer|client|contact|enquiries)\b/g, ' ').replace(/\s+/g, ' ').trim();
    if (person) return { type: 'send', template, person };
  }
  // "email ravi using welcome template"
  m = /^(?:send|email|mail)\s+(.+?)\s+(?:using|with|by)\s+(.+)$/.exec(tidy(t));
  if (m) {
    const template = m[2].replace(/\b(email|mail|template|templates|message)\b/g, ' ').replace(/\s+/g, ' ').trim();
    const person = m[1].replace(/\b(email|mail|lead|customer|client|contact)\b/g, ' ').replace(/\s+/g, ' ').trim();
    if (person) return { type: 'send', template, person };
  }

  const period = periodOf(t);
  const asks = /\b(how many|how much|count|total|number of|many|list|who|which|members?|customers?|people|persons?|details|report|status|pending|balance|due|overdue|upcoming|any)\b/.test(t);
  const prodOf = (s: string) => {
    const pm = /\b(?:for|of|in|on|product|project)\s+(?:product\s+|project\s+)?(.+)$/.exec(s.replace(PERIOD_WORDS, ' ').replace(/\s+/g, ' '));
    return pm ? pm[1].replace(/\b(enquiries|leads?|payments?|paid|bookings|sitevisit|followups|list|show|me|how|many|is|are|came|coming|have|we|got|there|now|members?|customers?|people|please)\b/g, ' ').replace(/\s+/g, ' ').trim() || null : null;
  };
  // questions about money, bookings, site visits and follow-ups: answered in the chat from the real data
  const topic: Topic | null =
    /\b(paid|payments?|collections?|collected|received|receipts?)\b/.test(t) && (period || asks) ? 'payments'
    : /\b(pending|balance|outstanding)\b/.test(t) && /\b(amount|money|payments?|balance|paid)\b/.test(t) ? 'pending'
    : /\bsitevisit\b/.test(t) && (period || asks) ? 'visits'
    : /\bfollowups\b/.test(t) && (period || asks) ? 'followups'
    : /\bbookings\b/.test(t) && (period || asks) ? 'bookings'
    : null;
  if (topic) return { type: 'report', topic, when: period, product: prodOf(t) };

  const mentionsLeads = /\b(enquiries|leads?)\b/.test(t);
  const wantsCount = /\b(how many|how much|count|total|number of|many)\b/.test(t);
  const productOf = (s: string) => {
    const pm = /\b(?:for|of|in|on|product|project)\s+(?:product\s+|project\s+)?(.+)$/.exec(s.replace(PERIOD_WORDS, ' ').replace(/\s+/g, ' '));
    return pm ? pm[1].replace(/\b(enquiries|leads?|is|are|coming|came|received|only|please|have|we|got|there|now)\b/g, ' ').replace(/\s+/g, ' ').trim() : '';
  };
  // "show today's enquiries" / "how many enquiries today for project 3"
  if (mentionsLeads && (period || wantsCount)) {
    const product = productOf(t) || null;
    return wantsCount ? { type: 'count', when: period, product } : { type: 'leads', when: period, product };
  }
  // "enquiries for project 3" without a period
  const pm = /\b(?:enquiries|leads?)\s+(?:for|of|in)\s+(.+)$/.exec(t);
  if (pm && !findPage(pm[1])) return { type: 'leads', when: null, product: tidy(pm[1]) || null };

  // Anything that names a page, in any word order: "sales open", "I want email templates", "open the backup page",
  // also with a period: "open sales for today"
  const found = findPage(t);
  // "his profile" is a lead's page, not "My profile"
  const page = found?.href === '/profile' && /\b(his|her|their|him|them)\b/.test(t) ? null : found;
  const rest =` ${t.replace(PERIOD_WORDS, ' ')} `;
  const left = (page ? page.words.reduce((s, w) => s.split(` ${w} `).join(' '), rest) : rest)
    .split(' ').filter((w) => w && !STOP.has(w));
  if (page && !left.length) return { type: 'navigate', href: page.href, label: page.label, when: period };

  // "apply today date filter" / "filter by this month" / "only today": a filter for the page already open
  if (period && !page && !left.some((w) => !FILTER_WORDS.has(w))) return { type: 'filter', when: period };

  // "open his details" / "open krishna lead details" / "the second one": one lead's own page
  const pickWord = /\b(first|second|third|fourth|fifth|1st|2nd|3rd|4th|5th)\b/.exec(t);
  if (/\b(details?|profile|full page|him|her|his|their|them)\b/.test(t) || (pickWord && left.every((w) => DETAIL_WORDS.has(w) || ORD[w]))) {
    const words = left.filter((w) => !DETAIL_WORDS.has(w) && !ORD[w] && /^[a-z.]+$/.test(w));
    if (words.length <= 3) return { type: 'detail', query: words.join(' ') || null, pick: pickWord ? ORD[pickWord[1]] ?? null : null };
  }

  // "find ravi" / "vinod data open" / "show lead ravi" / just "ravi": search the leads for that name
  const query = left.filter((w) => /^[a-z.]+$/.test(w));
  if (query.length >= 1 && query.length <= 3 && query.length === left.length) return { type: 'find', query: query.join(' ') };
  if (page) return { type: 'navigate', href: page.href, label: page.label };

  return { type: 'unknown', text: raw };
}

/** Words that carry no meaning in a command. */
const STOP = new Set(('open go goto to show take me want see view display visit launch need check please the a an my page menu screen tab section data details detail info ' +
  'information of for is it i can you could would like now and list all find search look up lookup get give about on in at with this that name lead leads customer client contact them him her ' +
  'into inside enter go goto his their pannu pannunga panni pannidu kaattu kaatu kaatunga sollu podu thira thirandhu').split(' '));
/** Words that only say "filter this page by date". */
const FILTER_WORDS = new Set('filter filters filtered apply applied set change select choose only date dates period range time by from keep make put use as wise based'.split(' '));
/** Words that only say "open the lead's own page". */
const DETAIL_WORDS = new Set('details detail profile full page him her his their them one ones person record'.split(' '));
/** How good is a spoken name against a real name: all spoken words found = 1, none = 0. */
export function nameScore(spoken: string, real: string): number {
  const a = normalize(spoken).split(' ').filter(Boolean);
  const b = ` ${normalize(real)} `;
  if (!a.length) return 0;
  const hit = a.filter((w) => b.includes(` ${w} `) || b.includes(` ${w}`)).length;
  return hit / a.length;
}

const ORD: Record<string, number> = { first: 1, one: 1, '1': 1, second: 2, two: 2, '2': 2, third: 3, three: 3, '3': 3, fourth: 4, four: 4, '4': 4, fifth: 5, five: 5, '5': 5 };
/** "the first one", "number 2", "two" -> 1-based number, or null. */
export function parseChoice(text: string, max: number): number | null {
  for (const w of normalize(text).split(' ')) {
    const n = ORD[w];
    if (n && n <= max) return n;
  }
  return null;
}

// ---------------------------------------------------------------- spoken details (names, emails, phone numbers)

const DIGIT_WORDS: Record<string, string> = { zero: '0', oh: '0', one: '1', two: '2', three: '3', four: '4', five: '5', six: '6', seven: '7', eight: '8', nine: '9' };

/** "nine eight seven six..." or "98765 43210" -> "9876543210". Returns '' if there are fewer than 7 digits. */
export function spokenPhone(text: string): string {
  const digits = normalize(text).split(' ').map((w) => DIGIT_WORDS[w] ?? w.replace(/\D/g, '')).join('');
  return digits.length >= 7 ? digits.slice(-15) : '';
}

/** "ravi at gmail dot com" / "ravi at the rate gmail dot com" / "ravi@gmail.com" -> "ravi@gmail.com", or '' if it is not an email. */
export function spokenEmail(text: string): string {
  let s = ` ${text.toLowerCase().replace(/[,;]/g, ' ')} `;
  s = s.replace(/\s+at the rate( of)?\s+/g, '@').replace(/\s+at\s+/g, '@').replace(/\s+dot\s+/g, '.')
    .replace(/\s+underscore\s+/g, '_').replace(/\s+(dash|hyphen)\s+/g, '-');
  s = s.replace(/\s+/g, '');
  s = s.replace(/\.+$/, '');
  return /^[a-z0-9._%+-]+@[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(s) ? s : '';
}

const titleCase = (s: string) => s.replace(/\b[a-z]/g, (c) => c.toUpperCase());

/** "his name is ravi kumar" -> "Ravi Kumar". */
export function spokenName(text: string): string {
  const cleaned = normalize(text)
    .replace(/^(?:his|her|their|the|new)?\s*(?:user|lead|customer|staff|person)?\s*name\s+(?:is|will be)\s+/, '')
    .replace(/^(?:it is|its|it s|this is|named|called)\s+/, '')
    .replace(/[^a-z\s.]/g, '').replace(/\s+/g, ' ').trim();
  return titleCase(cleaned);
}

/** Pulls what was already said in the first sentence: "create user ravi kumar email ravi at gmail dot com role sales executive". */
export function inlineDetails(rest: string): { name?: string; email?: string; phone?: string; roleWords?: string; productWords?: string } {
  let r = ` ${normalize(rest)} `;
  const out: { name?: string; email?: string; phone?: string; roleWords?: string; productWords?: string } = {};
  const mail = /\bemail(?: id| address)?(?: is)?\s+(.+?)(?=\s+(?:role|phone|mobile|number|project|product|source)\b|\s*$)/.exec(r);
  if (mail) { const e = spokenEmail(mail[1]); if (e) { out.email = e; r = r.replace(mail[0], ' '); } }
  const role = /\b(?:role|as|designation)\s+(?:is\s+)?(.+?)(?=\s+(?:email|phone|mobile|number|project|product|source)\b|\s*$)/.exec(r);
  if (role) { out.roleWords = role[1].trim(); r = r.replace(role[0], ' '); }
  const phone = /\b(?:phone|mobile|number|contact)(?: number)?(?: is)?\s+(.+?)(?=\s+(?:email|role|project|product|source)\b|\s*$)/.exec(r);
  if (phone) { const p = spokenPhone(phone[1]); if (p) { out.phone = p; r = r.replace(phone[0], ' '); } }
  const prod = /\b(?:project|product)\s+(.+?)(?=\s+(?:email|role|phone|mobile|number|source)\b|\s*$)/.exec(r);
  if (prod) { out.productWords = prod[1].trim(); r = r.replace(prod[0], ' '); }
  const name = spokenName(r.replace(/\b(?:name|named|called|with|for)\b/g, ' '));
  if (name) out.name = name;
  return out;
}