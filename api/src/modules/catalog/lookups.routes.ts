import { Router, RequestHandler } from 'express';
import { z, ZodObject, ZodRawShape } from 'zod';
import { db } from '../../db/knex';
import { asyncHandler, getAuth, requirePerm, parse } from '../../core/context';
import { notFound, conflict, forbidden } from '../../core/errors';
import { uuid } from '../../core/util';
import { toDb } from '../../core/case';
import { audit } from '../../core/audit';

const superAdminOnly: RequestHandler = (req, _res, next) => (req.auth?.roleName === 'Super Admin' ? next() : next(forbidden('Only a Super Admin can add, change or remove products')));

export const lookupsRouter = Router();

async function assertFreeProductCode(table: string, code: unknown, exceptId?: number) {
  if (table !== 'services' || !code) return;
  const used = await db(table).where({ product_code: String(code) }).modify((b) => { if (exceptId) b.whereNot({ id: exceptId }); }).first();
  if (used) throw conflict(`Product ID "${code}" is already used by "${used.name}"`, null, 'DUPLICATE');
}

/** Replace the sales people assigned to a project (the same list the Users screen edits from the other side). */
async function setServiceTeam(serviceId: number, userIds: number[]) {
  const ids = [...new Set(userIds)];
  if (ids.length) {
    const found = await db('users').whereIn('id', ids).whereNull('deleted_at').pluck('id');
    if (found.length !== ids.length) throw notFound('User');
  }
  await db.transaction(async (trx) => {
    await trx('user_services').where({ service_id: serviceId }).delete();
    if (ids.length) await trx('user_services').insert(ids.map((user_id) => ({ user_id, service_id: serviceId })));
  });
}

/**
 * Managed lists (sources, services, lost reasons, tags) live in the database, not in code.
 * Anyone signed in can read them (the UI needs them for dropdowns); only settings:manage can change them.
 * "Delete" is a soft delete so historical leads keep their labels.
 */
function lookup<S extends ZodRawShape>(
  path: string,
  table: string,
  entity: string,
  shape: S,
  opts: { orderBy?: string } = {},
) {
  const create = z.object(shape);
  const update = create.partial() as unknown as ZodObject<ZodRawShape>;

  lookupsRouter.get(
    `/${path}`,
    asyncHandler(async (req, res) => {
      const qb = db(table).whereNull('deleted_at').orderBy(opts.orderBy ?? 'name');
      if (req.query.active === 'true' && table !== 'tags') qb.where('is_active', 1);
      const rows = await qb.select();
      if (table === 'services' && rows.length) {
        // the sales people who handle each project (set on the Users screen)
        const links = await db('user_services as us').join('users as u', 'u.id', 'us.user_id')
          .whereIn('us.service_id', rows.map((r: any) => r.id)).whereNull('u.deleted_at').where('u.is_active', 1)
          .orderBy('u.name').select('us.service_id', 'u.id', 'u.name');
        for (const r of rows as any[]) r.sales_team = links.filter((l: any) => l.service_id === r.id).map((l: any) => ({ id: l.id, name: l.name }));
      }
      res.json({ data: rows });
    }),
  );

  // Products (projects) can only be added, changed or removed by a Super Admin; the other lists need the settings right.
  const manage = table === 'services' ? [requirePerm('settings:manage'), superAdminOnly] : [requirePerm('settings:manage')];

  lookupsRouter.post(
    `/${path}`,
    ...manage,
    asyncHandler(async (req, res) => {
      const auth = getAuth(req);
      const { salesTeamIds, ...body } = parse(create, req.body) as Record<string, unknown> & { salesTeamIds?: number[] };
      const dup = await db(table).whereNull('deleted_at').whereRaw('LOWER(name) = ?', [String(body.name).toLowerCase()]).first();
      if (dup) throw conflict(`${entity} "${body.name}" already exists`, null, 'DUPLICATE');
      await assertFreeProductCode(table, body.productCode);
      const [id] = await db(table).insert({ uuid: uuid(), ...toDb(body) });
      if (table === 'services' && salesTeamIds) await setServiceTeam(id, salesTeamIds);
      // every product needs a Product ID for website forms: generate one when none was typed
      if (table === 'services' && !body.productCode) await db(table).where({ id }).update({ product_code: `P${String(id).padStart(3, '0')}` });
      await audit(auth, `${entity}.create`, entity, id, null, body);
      res.status(201).json({ data: await db(table).where({ id }).first() });
    }),
  );

  lookupsRouter.patch(
    `/${path}/:id`,
    ...manage,
    asyncHandler(async (req, res) => {
      const auth = getAuth(req);
      const { salesTeamIds, ...body } = parse(update, req.body) as Record<string, unknown> & { salesTeamIds?: number[] };
      const row = await db(table).where({ id: req.params.id }).whereNull('deleted_at').first();
      if (!row) throw notFound(entity);
      await assertFreeProductCode(table, body.productCode, row.id);
      const patch = toDb(body);
      if (table === 'services' && patch.product_code === null) delete patch.product_code; // a product keeps its ID
      if (Object.keys(patch).length) await db(table).where({ id: row.id }).update(patch);
      if (table === 'services' && salesTeamIds) await setServiceTeam(row.id, salesTeamIds);
      await audit(auth, `${entity}.update`, entity, row.id, row, patch);
      res.json({ data: await db(table).where({ id: row.id }).first() });
    }),
  );

  lookupsRouter.delete(
    `/${path}/:id`,
    ...manage,
    asyncHandler(async (req, res) => {
      const auth = getAuth(req);
      const row = await db(table).where({ id: req.params.id }).whereNull('deleted_at').first();
      if (!row) throw notFound(entity);
      await db(table).where({ id: row.id }).update({
        deleted_at: new Date(), ...(row.is_active !== undefined ? { is_active: 0 } : {}), ...(table === 'services' ? { product_code: null } : {}),
      });
      await audit(auth, `${entity}.delete`, entity, row.id, row, null);
      res.json({ data: { ok: true } });
    }),
  );
}

const sourceTypes = ['website', 'ads', 'social', 'referral', 'manual'] as const;

lookup('lead-sources', 'lead_sources', 'lead_source', {
  name: z.string().trim().min(1).max(80),
  type: z.enum(sourceTypes).optional(),
  isActive: z.boolean().optional(),
});

lookup('services', 'services', 'service', {
  name: z.string().trim().min(1).max(120),
  productCode: z.string().trim().regex(/^[A-Za-z0-9_-]{1,30}$/, 'Use letters, numbers, - or _ (no spaces)').nullable().optional(),
  category: z.string().trim().max(80).nullable().optional(),
  description: z.string().trim().max(500).nullable().optional(),
  defaultPrice: z.number().nonnegative().nullable().optional(),
  currency: z.string().length(3).toUpperCase().optional(),
  defaultOwnerTeam: z.number().int().positive().nullable().optional(),
  salesTeamIds: z.array(z.number().int().positive()).max(200).optional(), // sales people who handle this project
  isActive: z.boolean().optional(),
});

lookup('lost-reasons', 'lost_reasons', 'lost_reason', {
  name: z.string().trim().min(1).max(120),
  appliesTo: z.enum(['lead', 'deal', 'unqualified']).optional(),
  isActive: z.boolean().optional(),
});

lookup('tags', 'tags', 'tag', {
  name: z.string().trim().min(1).max(60),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
});
