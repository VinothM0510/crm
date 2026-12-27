export type Scope = 'own' | 'team' | 'all';

/** Every permission is a `module:action` string. Roles attach permissions with a data scope. */
export const PERMISSIONS: Array<[string, string]> = [
  ['dashboard:view', 'See the dashboard'],
  ['leads:view', 'View leads'],
  ['leads:create', 'Create leads'],
  ['leads:update', 'Edit leads'],
  ['leads:assign', 'Assign or reassign leads'],
  ['leads:status', 'Change lead status'],
  ['leads:reopen', 'Reopen Lost / Unqualified leads'],
  ['leads:convert', 'Convert a lead to customer + deal'],
  ['leads:delete', 'Delete leads'],
  ['leads:merge', 'Merge duplicate leads'],
  ['leads:import', 'Import leads from CSV'],
  ['leads:export', 'Export leads'],
  ['leads:queue', 'See the unassigned queue'],
  ['enquiries:view', 'View enquiries and spam queue'],
  ['enquiries:manage', 'Link enquiries, mark spam, block senders'],
  ['contacts:view', 'View contacts'],
  ['contacts:create', 'Create contacts'],
  ['contacts:update', 'Edit contacts'],
  ['contacts:delete', 'Delete contacts'],
  ['companies:view', 'View companies'],
  ['companies:create', 'Create companies'],
  ['companies:update', 'Edit companies'],
  ['companies:delete', 'Delete companies'],
  ['deals:view', 'View deals and pipeline'],
  ['deals:create', 'Create deals'],
  ['deals:update', 'Edit deals'],
  ['deals:stage', 'Move deals between stages'],
  ['deals:delete', 'Delete deals'],
  ['deals:value', 'See deal values'],
  ['followups:view', 'View follow-ups'],
  ['followups:create', 'Create follow-ups'],
  ['followups:update', 'Edit and complete follow-ups'],
  ['tasks:view', 'View tasks'],
  ['tasks:create', 'Create tasks'],
  ['tasks:update', 'Edit and complete tasks'],
  ['tasks:delete', 'Delete tasks'],
  ['notes:view', 'View notes and communication log'],
  ['notes:create', 'Add notes and log communication'],
  ['notes:update', 'Edit notes'],
  ['notes:delete', 'Delete notes'],
  ['emails:send', 'Send emails to records'],
  ['templates:view', 'Use email templates'],
  ['templates:manage', 'Manage email templates'],
  ['campaigns:manage', 'Create and send email campaigns to leads'],
  ['reports:view', 'View performance reports'],
  ['reports:sources', 'View source and campaign reports'],
  ['reports:export', 'Export reports and data'],
  ['users:view', 'View users'],
  ['users:manage', 'Create and edit users'],
  ['roles:manage', 'Manage roles and permissions'],
  ['teams:manage', 'Manage teams'],
  ['settings:manage', 'Sources, services, forms, API keys, rules, SLA, custom fields'],
  ['audit:view', 'View the audit log'],
  ['jobs:manage', 'View and retry failed background jobs'],
];

type Grant = Record<string, Scope>;

const only = (scope: Scope, keys: string[]): Grant => Object.fromEntries(keys.map((k) => [k, scope]));
const allKeys = PERMISSIONS.map(([k]) => k);
const viewKeys = allKeys.filter((k) => k.endsWith(':view'));

/** Default roles seeded on first run (matches the permission matrix in the blueprint). */
export const DEFAULT_ROLES: Array<{ name: string; description: string; grants: Grant }> = [
  {
    name: 'Super Admin',
    description: 'Owner or CTO. All data and all settings, including roles and API keys.',
    grants: only('all', allKeys),
  },
  {
    name: 'Admin',
    description: 'Operations head. All data; manages users, sources, templates, rules. Cannot edit Super Admins.',
    grants: only('all', allKeys.filter((k) => k !== 'roles:manage')),
  },
  {
    name: 'Sales Manager',
    description: 'Team lead. Team data; assigns and reassigns leads; sees team reports.',
    grants: {
      ...only('team', [
        'dashboard:view', 'leads:view', 'leads:create', 'leads:update', 'leads:assign', 'leads:status', 'leads:reopen',
        'leads:convert', 'leads:merge', 'leads:export', 'leads:queue', 'enquiries:view', 'enquiries:manage',
        'contacts:view', 'contacts:create', 'contacts:update', 'companies:view', 'companies:create',
        'companies:update', 'deals:view', 'deals:create', 'deals:update', 'deals:stage', 'deals:value',
        'followups:view', 'followups:create', 'followups:update', 'tasks:view', 'tasks:create', 'tasks:update',
        'tasks:delete', 'notes:view', 'notes:create', 'notes:update', 'notes:delete', 'emails:send',
        'templates:view', 'campaigns:manage', 'reports:view', 'reports:sources', 'reports:export', 'users:view',
      ]),
    },
  },
  {
    name: 'Sales Executive',
    description: 'Sales rep. Sees and can work on the leads of every project, so a colleague can cover when someone is on leave.',
    grants: {
      ...only('own', [
        'dashboard:view', 'companies:view', 'companies:create', 'companies:update',
        'tasks:view', 'tasks:create', 'tasks:update', 'emails:send', 'templates:view', 'reports:view',
      ]),
      // the whole sales team shares the lead work: every project, every lead
      ...only('all', [
        'leads:view', 'leads:create', 'leads:update', 'leads:status', 'leads:convert',
        'contacts:view', 'contacts:create', 'contacts:update',
        'deals:view', 'deals:create', 'deals:update', 'deals:stage', 'deals:value',
        'followups:view', 'followups:create', 'followups:update',
        'notes:view', 'notes:create', 'notes:update',
      ]),
    },
  },
  {
    name: 'Marketing',
    description: 'Campaign owner. Reads leads and sources; full source/campaign reports; manages email templates.',
    grants: {
      ...only('all', [
        'dashboard:view', 'leads:view', 'enquiries:view', 'contacts:view', 'companies:view', 'deals:view',
        'reports:view', 'reports:sources', 'reports:export', 'templates:view', 'templates:manage', 'campaigns:manage',
      ]),
    },
  },
  {
    name: 'Support / Account Manager',
    description: 'Post-sale. Customers and their deals; limited lead access.',
    grants: {
      ...only('team', [
        'dashboard:view', 'contacts:view', 'contacts:create', 'contacts:update', 'companies:view',
        'companies:create', 'companies:update', 'deals:view', 'deals:update', 'deals:stage', 'deals:value',
      ]),
      ...only('own', [
        'leads:view', 'followups:view', 'followups:create', 'followups:update', 'tasks:view', 'tasks:create',
        'tasks:update', 'notes:view', 'notes:create', 'notes:update', 'emails:send', 'templates:view',
      ]),
    },
  },
  {
    name: 'Viewer',
    description: 'Director or auditor. Read-only on all data, no export.',
    grants: only(
      'all',
      viewKeys.filter((k) => !['users:view', 'audit:view'].includes(k)).concat(['deals:value', 'reports:sources']),
    ),
  },
];

export const LEAD_STATUSES = [
  'New', 'Assigned', 'Attempted Contact', 'Contacted', 'Qualifying', 'Qualified',
  'Nurturing', 'Unqualified', 'Duplicate', 'Converted', 'Lost',
] as const;
export type LeadStatus = (typeof LEAD_STATUSES)[number];
