import bcrypt from 'bcryptjs';
import { db } from './knex';
import { config } from '../config';
import { PERMISSIONS, DEFAULT_ROLES } from '../core/permissions';
import { uuid, sha256, randomToken, toJson } from '../core/util';

/**
 * Idempotent seed: permissions, default roles, managed lists, pipeline, templates, first Super Admin.
 * Re-running never overwrites edits; it only adds what is missing (including permissions added in new releases).
 * `--demo` additionally creates a manager, two sales reps and a website form + API key for trying things out.
 */
export async function seed(opts: { demo?: boolean; silent?: boolean } = {}) {
  const say = (m: string) => { if (!opts.silent) console.log(m); };

  // ---------------------------------------------------------------- permissions & roles
  const newKeys = new Set<string>();
  for (const [key, description] of PERMISSIONS) {
    const [module, action] = key.split(':');
    const exists = await db('permissions').where({ perm_key: key }).first();
    if (!exists) {
      await db('permissions').insert({ perm_key: key, module, action, description });
      newKeys.add(key);
    }
  }
  const permIds = new Map<string, number>((await db('permissions').select('id', 'perm_key')).map((p: any) => [p.perm_key, p.id]));

  for (const role of DEFAULT_ROLES) {
    let r = await db('roles').where({ name: role.name }).first();
    if (!r) {
      const [id] = await db('roles').insert({ uuid: uuid(), name: role.name, description: role.description, is_system: 1 });
      r = { id };
      say(`Created role: ${role.name}`);
    }
    const have = new Set((await db('role_permissions').where({ role_id: r.id }).select('permission_id')).map((x: any) => x.permission_id));
    const missing = Object.entries(role.grants).filter(([k]) => !have.has(permIds.get(k)!));
    // Grant everything on first creation. Afterwards only grant permissions introduced by a new release,
    // so a permission an admin removed from a system role stays removed.
    const toAdd = have.size === 0 ? missing : missing.filter(([k]) => newKeys.has(k));
    if (toAdd.length) await db('role_permissions').insert(toAdd.map(([k, scope]) => ({ role_id: r.id, permission_id: permIds.get(k)!, scope })));
  }

  // ---------------------------------------------------------------- team
  let team = await db('teams').where({ name: 'Sales Team' }).whereNull('deleted_at').first();
  if (!team) {
    const [id] = await db('teams').insert({ uuid: uuid(), name: 'Sales Team' });
    team = { id };
  }

  // ---------------------------------------------------------------- managed lists
  const sources: Array<[string, string]> = [
    ['Website', 'website'], ['Landing Page', 'website'], ['Google Ads', 'ads'], ['Meta Ads', 'ads'], ['LinkedIn', 'social'],
    ['Referral', 'referral'], ['Email', 'manual'], ['Phone', 'manual'], ['Walk-in', 'manual'],
  ];
  for (const [name, type] of sources) {
    if (!(await db('lead_sources').whereRaw('LOWER(name) = ?', [name.toLowerCase()]).first())) await db('lead_sources').insert({ uuid: uuid(), name, type });
  }
  const services = [
    ['Web Development', 'Development'], ['Mobile App Development', 'Development'], ['UI/UX Design', 'Design'],
    ['SEO', 'Marketing'], ['Digital Marketing', 'Marketing'], ['Maintenance & AMC', 'Support'],
  ];
  // Sample products are only for demo/test data: a real install starts with your own products.
  for (const [name, category] of opts.demo ? services : []) {
    if (!(await db('services').whereRaw('LOWER(name) = ?', [name.toLowerCase()]).first())) await db('services').insert({ uuid: uuid(), name, category });
  }
  const reasons: Array<[string, string]> = [
    ['Price', 'lead'], ['Chose a competitor', 'lead'], ['No response', 'lead'], ['Timing', 'lead'], ['Other', 'lead'],
    ['Spam', 'unqualified'], ['Out of scope', 'unqualified'], ['Student or job-seeker', 'unqualified'], ['Budget far below minimum', 'unqualified'],
    ['Price', 'deal'], ['Chose a competitor', 'deal'], ['No response', 'deal'], ['Timing', 'deal'], ['Requirement dropped', 'deal'], ['Other', 'deal'],
  ];
  for (const [name, applies] of reasons) {
    if (!(await db('lost_reasons').where({ name, applies_to: applies }).first())) await db('lost_reasons').insert({ uuid: uuid(), name, applies_to: applies });
  }

  // ---------------------------------------------------------------- pipeline
  if (!(await db('pipelines').whereNull('deleted_at').first())) {
    const [pid] = await db('pipelines').insert({ uuid: uuid(), name: 'Sales Pipeline', is_default: 1 });
    await db('pipeline_stages').insert([
      { uuid: uuid(), pipeline_id: pid, name: 'Discovery', position: 1, probability: 20, exit_criteria: 'Scope understood, estimate possible' },
      { uuid: uuid(), pipeline_id: pid, name: 'Proposal Sent', position: 2, probability: 50, exit_criteria: 'Proposal file attached and sent' },
      { uuid: uuid(), pipeline_id: pid, name: 'Negotiation', position: 3, probability: 75, exit_criteria: 'Customer says yes in principle' },
      { uuid: uuid(), pipeline_id: pid, name: 'On Hold', position: 4, probability: 10, is_on_hold: 1, exit_criteria: 'Review date required' },
      { uuid: uuid(), pipeline_id: pid, name: 'Won', position: 5, probability: 100, is_won: 1, exit_criteria: 'Contract, PO or advance payment received' },
      { uuid: uuid(), pipeline_id: pid, name: 'Lost', position: 6, probability: 0, is_lost: 1, exit_criteria: 'Lost reason required' },
    ]);
  }

  // ---------------------------------------------------------------- SLA + templates + form
  if (!(await db('sla_policies').first())) await db('sla_policies').insert({ uuid: uuid(), name: 'First response - 30 minutes', first_response_minutes: 30, auto_reassign: 0 });

  const templates = [
    {
      tpl_key: 'enquiry_ack', name: 'Enquiry acknowledgement (generic)', subject: 'We received your enquiry - {{company_name}}',
      body_html: '<p>Hi {{first_name}},</p><p>Thanks for getting in touch with {{company_name}}. We have received your enquiry about <strong>{{service}}</strong> and a member of our team will contact you shortly.</p><p>Regards,<br>{{company_name}}</p>',
    },
    {
      tpl_key: 'intro_after_call', name: 'Introduction after first call', subject: 'Great speaking with you, {{first_name}}',
      body_html: '<p>Hi {{first_name}},</p><p>Thank you for your time today. As discussed, I will share a proposal for {{service}} soon. Please let me know if you have any questions in the meantime.</p><p>Regards,<br>{{owner_name}}</p>',
    },
    {
      tpl_key: 'proposal_followup', name: 'Proposal follow-up', subject: 'Following up on our proposal',
      body_html: '<p>Hi {{first_name}},</p><p>I wanted to check whether you had a chance to review the proposal we sent for {{service}}. Happy to walk you through it on a quick call.</p><p>Regards,<br>{{owner_name}}</p>',
    },
    // ---- email campaign templates (category "campaign"): variables {{first_name}} {{name}} {{project}} {{company_name}} {{owner_name}}
    {
      tpl_key: 'campaign_site_visit', category: 'campaign', name: 'Campaign: Site visit invitation', subject: 'Visit {{project}} this weekend, {{first_name}}',
      body_html: '<p>Dear {{first_name}},</p><p>Thank you for your interest in <strong>{{project}}</strong>. We would love to show you the project in person.</p><p>We are arranging <strong>site visits this weekend</strong> with free pick-up and a walkthrough of the layout, amenities and pricing.</p><p>Reply to this email or call us to book your slot.</p><p>Warm regards,<br>{{owner_name}}<br>{{company_name}}</p>',
    },
    {
      tpl_key: 'campaign_still_interested', category: 'campaign', name: 'Campaign: Still interested?', subject: 'Still looking at {{project}}?',
      body_html: '<p>Hi {{first_name}},</p><p>You enquired about <strong>{{project}}</strong> recently. Are you still looking for a plot or home?</p><p>If your plans have changed, no problem. If you are still interested, reply to this email and our team will share the latest availability and offers.</p><p>Regards,<br>{{owner_name}}<br>{{company_name}}</p>',
    },
    {
      tpl_key: 'campaign_special_offer', category: 'campaign', name: 'Campaign: Special offer', subject: 'Special offer on {{project}} - limited period',
      body_html: '<p>Dear {{first_name}},</p><p>For a limited period we are offering a <strong>special launch price</strong> on <strong>{{project}}</strong>.</p><ul><li>Limited units available</li><li>Flexible payment plans</li><li>Free site visit</li></ul><p>Reply to this email to reserve your unit before the offer closes.</p><p>Regards,<br>{{company_name}}</p>',
    },
  ];
  for (const t of templates) {
    if (!(await db('email_templates').where({ tpl_key: t.tpl_key }).whereNull('service_id').first())) {
      await db('email_templates').insert({ uuid: uuid(), ...t, variables: toJson(['first_name', 'name', 'service', 'company_name', 'owner_name', 'message']) });
    }
  }
  if (!(await db('forms').where({ form_key: 'contact-us' }).first())) {
    const web = await db('lead_sources').where({ name: 'Website' }).first();
    await db('forms').insert({ uuid: uuid(), name: 'Contact us', site: 'Main website', form_key: 'contact-us', default_source_id: web?.id ?? null });
  }

  // ---------------------------------------------------------------- first Super Admin
  const sa = await db('roles').where({ name: 'Super Admin' }).first();
  if (!(await db('users').where({ email: config.SEED_ADMIN_EMAIL.toLowerCase() }).first())) {
    await db('users').insert({
      uuid: uuid(), name: config.SEED_ADMIN_NAME, email: config.SEED_ADMIN_EMAIL.toLowerCase(), password_hash: await bcrypt.hash(config.SEED_ADMIN_PASSWORD, 12),
      role_id: sa.id, receives_leads: 0, must_change_password: config.isProd ? 1 : 0,
    });
    say(`Created Super Admin: ${config.SEED_ADMIN_EMAIL}`);
  }

  // ---------------------------------------------------------------- demo data
  let demoKey: string | null = null;
  if (opts.demo) {
    const roleId = async (n: string) => (await db('roles').where({ name: n }).first()).id as number;
    const people: Array<[string, string, string, number]> = [
      ['Priya Manager', 'manager@example.com', 'Sales Manager', 0],
      ['Rahul Sales', 'rep1@example.com', 'Sales Executive', 1],
      ['Sneha Sales', 'rep2@example.com', 'Sales Executive', 1],
      ['Meera Marketing', 'marketing@example.com', 'Marketing', 0],
    ];
    const hash = await bcrypt.hash('Demo@12345', 10);
    for (const [name, email, role, rec] of people) {
      if (!(await db('users').where({ email }).first())) {
        const [uid] = await db('users').insert({ uuid: uuid(), name, email, password_hash: hash, role_id: await roleId(role), team_id: team.id, receives_leads: rec });
        if (role === 'Sales Manager') await db('teams').where({ id: team.id }).update({ manager_id: uid });
      }
    }
    if (!(await db('api_keys').where({ name: 'Demo website' }).first())) {
      demoKey = `crm_live_${randomToken(32)}`;
      await db('api_keys').insert({ uuid: uuid(), name: 'Demo website', key_prefix: demoKey.slice(0, 12), key_hash: sha256(demoKey), allowed_origins: toJson([]) });
    }
    say('Demo users created (password Demo@12345): manager@, rep1@, rep2@, marketing@example.com');
    if (demoKey) say(`Demo API key (shown once): ${demoKey}`);
  }
  return { demoKey };
}

if (require.main === module) {
  seed({ demo: process.argv.includes('--demo') }).then(
    async () => {
      await db.destroy();
      process.exit(0);
    },
    async (e) => {
      console.error(e);
      await db.destroy();
      process.exit(1);
    },
  );
}
