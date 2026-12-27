import { db, Tx } from '../../db/knex';
import { uuid } from '../../core/util';
import { logActivity } from '../../core/activity';

/** Contacts are the single source of truth for a person: leads and deals point to a contact. */
export interface ContactMatch {
  contact: any;
  /** hard = safe to link automatically; soft = flag for human review */
  level: 'hard' | 'soft';
  by: 'email' | 'phone' | 'domain_name';
}

export async function findExistingContact(
  q: { email?: string | null; phoneE164?: string | null; companyDomain?: string | null; firstName?: string | null; lastName?: string | null },
  tx: Tx = db,
): Promise<ContactMatch | null> {
  if (q.email) {
    const c = await tx('contacts').where({ email: q.email }).whereNull('deleted_at').orderBy('id', 'asc').first();
    if (c) return { contact: c, level: 'hard', by: 'email' };
  }
  if (q.phoneE164) {
    const c = await tx('contacts').where({ phone_e164: q.phoneE164 }).whereNull('deleted_at').orderBy('id', 'asc').first();
    if (c) {
      // Same phone but a different known email: could be a colleague or a shared line, so review manually.
      const hard = !c.email || !q.email || c.email === q.email;
      return { contact: c, level: hard ? 'hard' : 'soft', by: 'phone' };
    }
  }
  if (q.companyDomain && q.firstName) {
    const c = await tx('contacts as c')
      .join('companies as co', 'co.id', 'c.company_id')
      .where('co.domain', q.companyDomain)
      .whereNull('c.deleted_at')
      .whereNull('co.deleted_at')
      .whereRaw('LOWER(c.first_name) = ?', [q.firstName.toLowerCase()])
      .modify((b) => {
        if (q.lastName) b.whereRaw('LOWER(c.last_name) = ?', [q.lastName.toLowerCase()]);
      })
      .select('c.*')
      .first();
    if (c) return { contact: c, level: 'soft', by: 'domain_name' };
  }
  return null;
}

export async function findOrCreateCompany(
  tx: Tx,
  c: { name?: string | null; domain?: string | null; website?: string | null; ownerId?: number | null; createdBy?: number | null; city?: string | null; country?: string | null },
): Promise<number | null> {
  const name = c.name?.trim();
  if (!name && !c.domain) return null;
  const q = tx('companies').whereNull('deleted_at');
  if (c.domain) q.where('domain', c.domain);
  else q.whereRaw('LOWER(name) = ?', [name!.toLowerCase()]);
  const existing = await q.first();
  if (existing) return existing.id;
  const [id] = await tx('companies').insert({
    uuid: uuid(), name: name ?? c.domain, domain: c.domain ?? null, website: c.website ?? null,
    city: c.city ?? null, country: c.country ?? null, owner_id: c.ownerId ?? null, created_by: c.createdBy ?? null, updated_by: c.createdBy ?? null,
  });
  await logActivity({ entityType: 'company', entityId: id, actorId: c.createdBy ?? null, type: 'created', summary: `Company "${name ?? c.domain}" created` }, tx);
  return id;
}

export async function createContact(
  tx: Tx,
  c: {
    firstName: string; lastName?: string | null; email?: string | null; phoneE164?: string | null; phoneRaw?: string | null;
    companyId?: number | null; designation?: string | null; city?: string | null; country?: string | null;
    ownerId?: number | null; consentAt?: Date | null; consentPolicyVersion?: string | null; createdBy?: number | null;
    alternateNumber?: string | null; secondContactName?: string | null; secondContactNumber?: string | null; location?: string | null;
  },
): Promise<number> {
  const [id] = await tx('contacts').insert({
    uuid: uuid(),
    first_name: c.firstName.slice(0, 120),
    last_name: c.lastName?.slice(0, 120) ?? null,
    email: c.email ?? null,
    phone_e164: c.phoneE164 ?? null,
    phone_raw: c.phoneRaw?.slice(0, 40) ?? null,
    alternate_number: c.alternateNumber?.slice(0, 40) ?? null,
    second_contact_name: c.secondContactName?.slice(0, 120) ?? null,
    second_contact_number: c.secondContactNumber?.slice(0, 40) ?? null,
    location: c.location?.slice(0, 255) ?? null,
    company_id: c.companyId ?? null,
    designation: c.designation?.slice(0, 120) ?? null,
    city: c.city?.slice(0, 120) ?? null,
    country: c.country?.slice(0, 80) ?? null,
    owner_id: c.ownerId ?? null,
    consent_at: c.consentAt ?? null,
    consent_policy_version: c.consentPolicyVersion ?? null,
    created_by: c.createdBy ?? null,
    updated_by: c.createdBy ?? null,
  });
  await logActivity({ entityType: 'contact', entityId: id, actorId: c.createdBy ?? null, type: 'created', summary: 'Contact created' }, tx);
  return id;
}

/** Fill gaps on an existing contact from fresh enquiry data without overwriting known values. */
export async function enrichContact(
  tx: Tx,
  contactId: number,
  d: { phoneE164?: string | null; phoneRaw?: string | null; email?: string | null; designation?: string | null; city?: string | null; country?: string | null; companyId?: number | null; consentAt?: Date | null; consentPolicyVersion?: string | null; alternateNumber?: string | null; location?: string | null },
) {
  const c = await tx('contacts').where({ id: contactId }).first();
  if (!c) return;
  const patch: Record<string, unknown> = {};
  if (!c.phone_e164 && d.phoneE164) { patch.phone_e164 = d.phoneE164; patch.phone_raw = d.phoneRaw ?? null; }
  if (!c.email && d.email) patch.email = d.email;
  if (!c.designation && d.designation) patch.designation = d.designation.slice(0, 120);
  if (!c.city && d.city) patch.city = d.city.slice(0, 120);
  if (!c.alternate_number && d.alternateNumber) patch.alternate_number = d.alternateNumber.slice(0, 40);
  if (!c.location && d.location) patch.location = d.location.slice(0, 255);
  if (!c.country && d.country) patch.country = d.country.slice(0, 80);
  if (!c.company_id && d.companyId) patch.company_id = d.companyId;
  if (d.consentAt && !c.consent_at) { patch.consent_at = d.consentAt; patch.consent_policy_version = d.consentPolicyVersion ?? null; }
  if (Object.keys(patch).length) await tx('contacts').where({ id: contactId }).update(patch);
}

/**
 * Open = still being worked: not Lost, Converted, Unqualified or Duplicate.
 * With a productId, only a lead for that product (or one with no product yet) counts, so each product keeps its own lead.
 */
export async function findOpenLeadForContact(contactId: number, tx: Tx = db, productId?: number | null) {
  return tx('leads')
    .where({ contact_id: contactId })
    .whereNull('deleted_at')
    .whereNotIn('status', ['Lost', 'Converted', 'Unqualified', 'Duplicate'])
    .modify((b) => {
      if (productId) b.where((w) => w.where('service_id', productId).orWhereNull('service_id'));
    })
    .orderBy('id', 'desc')
    .first();
}
