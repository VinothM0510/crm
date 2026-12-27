import { Router } from 'express';
import { z } from 'zod';
import { db } from '../../db/knex';
import { asyncHandler, getAuth, requirePerm, parse, pageParams, paginate, applySort, scopeUserIds, applyScope, has, qList } from '../../core/context';
import { badRequest, forbidden, notFound, unprocessable, conflict } from '../../core/errors';
import { likeEscape, uuid } from '../../core/util';
import { audit } from '../../core/audit';
import { logActivity } from '../../core/activity';
import { bus } from '../../core/events';
import { getEntityScoped, maskValues } from '../../core/access';
import { toDb } from '../../core/case';
import { getTimeline, typesFilter } from '../work/timeline';
import { clearPendingFollowUps, createFollowUp } from '../work/followups.service';

export const dealsRouter = Router();

const DEAL_COLS = [
  'd.id', 'd.uuid', 'd.title', 'd.value', 'd.currency', 'd.expected_close_date', 'd.review_date', 'd.pipeline_id', 'd.stage_id',
  's.name as stage_name', 's.probability', 's.is_won', 's.is_lost', 's.is_on_hold', 'd.owner_id', 'o.name as owner_name',
  'd.contact_id', 'c.first_name', 'c.last_name', 'c.email', 'd.company_id', 'co.name as company_name', 'd.service_id', 'sv.name as service_name',
  'd.lead_id', 'd.won_at', 'd.lost_at', 'd.lost_reason_id', 'd.next_follow_up_at', 'd.created_at', 'd.updated_at',
];

const dealQuery = () =>
  db('deals as d')
    .join('pipeline_stages as s', 's.id', 'd.stage_id')
    .join('contacts as c', 'c.id', 'd.contact_id')
    .leftJoin('companies as co', 'co.id', 'd.company_id')
    .leftJoin('users as o', 'o.id', 'd.owner_id')
    .leftJoin('services as sv', 'sv.id', 'd.service_id')
    .whereNull('d.deleted_at');

// ------------------------------------------------------------------ stage move (the only place that changes deal stage)
export async function moveDealStage(
  dealId: number,
  stageId: number,
  input: { lostReasonId?: number | null; lostNote?: string | null; reviewDate?: string | null; actorId: number },
) {
  const result = await db.transaction(async (trx) => {
    const deal = await trx('deals').where({ id: dealId }).whereNull('deleted_at').forUpdate().first();
    if (!deal) throw notFound('Deal');
    const stage = await trx('pipeline_stages').where({ id: stageId, pipeline_id: deal.pipeline_id }).first();
    if (!stage) throw badRequest('That stage does not belong to this deal\'s pipeline', { field: 'stageId' });
    if (deal.stage_id === stage.id) throw unprocessable('Deal is already in this stage', null, 'NO_CHANGE');
    const from = await trx('pipeline_stages').where({ id: deal.stage_id }).first();

    const patch: Record<string, unknown> = { stage_id: stage.id, updated_by: input.actorId };
    // leaving Won/Lost/On Hold clears the closing data
    patch.won_at = null; patch.lost_at = null; patch.lost_reason_id = null; patch.lost_note = null; patch.review_date = null;

    if (stage.is_lost) {
      if (!input.lostReasonId) throw unprocessable('A lost reason is required', { field: 'lostReasonId' }, 'REASON_REQUIRED');
      const r = await trx('lost_reasons').where({ id: input.lostReasonId, is_active: 1 }).whereIn('applies_to', ['deal', 'lead']).whereNull('deleted_at').first();
      if (!r) throw badRequest('Choose a valid lost reason', { field: 'lostReasonId' });
      patch.lost_at = new Date(); patch.lost_reason_id = r.id; patch.lost_note = input.lostNote?.slice(0, 500) ?? null;
    } else if (stage.is_won) {
      patch.won_at = new Date();
    } else if (stage.is_on_hold) {
      if (!input.reviewDate) throw unprocessable('A review date is required for On Hold', { field: 'reviewDate' }, 'REVIEW_DATE_REQUIRED');
      patch.review_date = input.reviewDate;
    }
    await trx('deals').where({ id: dealId }).update(patch);
    await trx('deal_stage_history').insert({ deal_id: dealId, from_stage_id: deal.stage_id, to_stage_id: stage.id, changed_by: input.actorId });

    if (stage.is_won || stage.is_lost) await clearPendingFollowUps(trx, 'deal', dealId);
    if (stage.is_on_hold) {
      await createFollowUp(trx, {
        entityType: 'deal', entityId: dealId, assignedTo: deal.owner_id ?? input.actorId, dueAt: new Date(`${input.reviewDate}T09:00:00Z`),
        type: 'call', notes: 'Review on-hold deal', createdBy: input.actorId,
      });
    }
    await logActivity({
      entityType: 'deal', entityId: dealId, actorId: input.actorId, type: 'stage_changed',
      summary: `Stage changed from ${from?.name ?? '-'} to ${stage.name}`, metadata: { fromStageId: deal.stage_id, toStageId: stage.id },
    }, trx);
    if (stage.is_won) await logActivity({ entityType: 'contact', entityId: deal.contact_id, actorId: input.actorId, type: 'deal_won', summary: `Deal "${deal.title}" won`, metadata: { dealId } }, trx);
    return { fromStageId: deal.stage_id as number, stage };
  });
  bus.emit('deal.stage_changed', { dealId, fromStageId: result.fromStageId, toStageId: stageId, actorId: input.actorId });
  if (result.stage.is_won) bus.emit('deal.won', { dealId, actorId: input.actorId });
  if (result.stage.is_lost) bus.emit('deal.lost', { dealId, actorId: input.actorId });
}

// ------------------------------------------------------------------ list & board
// Returned inside an object: a bare knex builder is "thenable" and would be executed by `await`.
async function filteredDeals(req: any, auth: any): Promise<{ qb: ReturnType<typeof dealQuery> }> {
  const qb = dealQuery().select(DEAL_COLS);
  applyScope(qb, await scopeUserIds(auth, 'deals:view'), 'd.owner_id');
  if (req.query.pipelineId) qb.where('d.pipeline_id', Number(req.query.pipelineId));
  const stage = qList(req.query.stage).map(Number).filter(Number.isFinite);
  if (stage.length) qb.whereIn('d.stage_id', stage);
  const owner = qList(req.query.owner);
  if (owner.length) qb.whereIn('d.owner_id', owner.map((o) => (o === 'me' ? auth.userId : Number(o))));
  if (req.query.status === 'open') qb.where('s.is_won', 0).where('s.is_lost', 0);
  if (req.query.status === 'won') qb.where('s.is_won', 1);
  if (req.query.status === 'lost') qb.where('s.is_lost', 1);
  if (req.query.contactId) qb.where('d.contact_id', Number(req.query.contactId));
  if (req.query.companyId) qb.where('d.company_id', Number(req.query.companyId));
  if (req.query.closeFrom) qb.where('d.expected_close_date', '>=', String(req.query.closeFrom));
  if (req.query.closeTo) qb.where('d.expected_close_date', '<=', String(req.query.closeTo));
  const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
  if (q) {
    const like = `%${likeEscape(q)}%`;
    qb.where((b) => b.where('d.title', 'like', like).orWhere('c.first_name', 'like', like).orWhere('c.last_name', 'like', like).orWhere('co.name', 'like', like));
  }
  return { qb };
}

dealsRouter.get(
  '/deals',
  requirePerm('deals:view'),
  asyncHandler(async (req, res) => {
    const auth = getAuth(req);
    const p = pageParams(req);
    const { qb } = await filteredDeals(req, auth);
    applySort(qb, p.sort, { created_at: 'd.created_at', title: 'd.title', value: 'd.value', expected_close_date: 'd.expected_close_date', stage: 's.position', next_follow_up_at: 'd.next_follow_up_at' }, ['d.id', 'desc']);
    res.json(await paginate(qb, p, (r) => maskValues(auth, r)));
  }),
);

dealsRouter.get(
  '/deals/board',
  requirePerm('deals:view'),
  asyncHandler(async (req, res) => {
    const auth = getAuth(req);
    const pipeline = req.query.pipelineId
      ? await db('pipelines').where({ id: Number(req.query.pipelineId) }).whereNull('deleted_at').first()
      : await db('pipelines').where({ is_default: 1 }).whereNull('deleted_at').first();
    if (!pipeline) throw notFound('Pipeline');
    const stages = await db('pipeline_stages').where({ pipeline_id: pipeline.id }).orderBy('position');
    const { qb } = await filteredDeals(req, auth);
    qb.where('d.pipeline_id', pipeline.id).orderBy('d.updated_at', 'desc').limit(1000);
    const deals = (await qb).map((r: any) => maskValues(auth, r));
    const canSeeValue = has(auth, 'deals:value');
    res.json({
      data: {
        pipeline: { id: pipeline.id, name: pipeline.name },
        // NB: not called "columns" - that key is passed through verbatim by the camelCase converter (saved-view columns).
        lanes: stages.map((s: any) => {
          const items = deals.filter((d: any) => d.stage_id === s.id);
          const total = items.reduce((a: number, d: any) => a + Number(d.value ?? 0), 0);
          return {
            stage: { id: s.id, name: s.name, position: s.position, probability: s.probability, isWon: !!s.is_won, isLost: !!s.is_lost, isOnHold: !!s.is_on_hold },
            count: items.length,
            totalValue: canSeeValue ? total : null,
            weightedValue: canSeeValue ? Math.round(total * s.probability) / 100 : null,
            deals: items,
          };
        }),
      },
    });
  }),
);

// ------------------------------------------------------------------ create / read / update
const dealBody = z.object({
  contactId: z.number().int().positive(),
  companyId: z.number().int().positive().nullable().optional(),
  pipelineId: z.number().int().positive().optional(),
  stageId: z.number().int().positive().optional(),
  serviceId: z.number().int().positive().nullable().optional(),
  title: z.string().trim().min(1).max(255),
  value: z.number().nonnegative().optional(),
  currency: z.string().length(3).toUpperCase().optional(),
  expectedCloseDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  ownerId: z.number().int().positive().nullable().optional(),
});

dealsRouter.post(
  '/deals',
  requirePerm('deals:create'),
  asyncHandler(async (req, res) => {
    const auth = getAuth(req);
    const b = parse(dealBody, req.body);
    await getEntityScoped(auth, 'contact', b.contactId, 'contacts:view');
    const contact = await db('contacts').where({ id: b.contactId }).first();
    const pipeline = b.pipelineId ? await db('pipelines').where({ id: b.pipelineId }).whereNull('deleted_at').first() : await db('pipelines').where({ is_default: 1 }).whereNull('deleted_at').first();
    if (!pipeline) throw unprocessable('No pipeline configured', null, 'NO_PIPELINE');
    const stage = b.stageId
      ? await db('pipeline_stages').where({ id: b.stageId, pipeline_id: pipeline.id, is_won: 0, is_lost: 0, is_on_hold: 0 }).first()
      : await db('pipeline_stages').where({ pipeline_id: pipeline.id, is_won: 0, is_lost: 0, is_on_hold: 0 }).orderBy('position').first();
    if (!stage) throw badRequest('Invalid starting stage', { field: 'stageId' });
    if (b.ownerId && b.ownerId !== auth.userId && !has(auth, 'leads:assign')) throw forbidden('You cannot assign deals to other users');
    const id = await db.transaction(async (trx) => {
      const [dealId] = await trx('deals').insert({
        uuid: uuid(), contact_id: b.contactId, company_id: b.companyId ?? contact.company_id ?? null, pipeline_id: pipeline.id, stage_id: stage.id,
        service_id: b.serviceId ?? null, title: b.title, value: b.value ?? 0, currency: (b.currency ?? 'INR'), expected_close_date: b.expectedCloseDate ?? null,
        owner_id: b.ownerId ?? auth.userId, created_by: auth.userId, updated_by: auth.userId,
      });
      await trx('deal_stage_history').insert({ deal_id: dealId, from_stage_id: null, to_stage_id: stage.id, changed_by: auth.userId });
      await logActivity({ entityType: 'deal', entityId: dealId, actorId: auth.userId, type: 'created', summary: `Deal created in ${stage.name}` }, trx);
      return dealId;
    });
    await audit(auth, 'deal.create', 'deal', id);
    res.status(201).json({ data: maskValues(auth, await dealQuery().select(DEAL_COLS).where('d.id', id).first()) });
  }),
);

dealsRouter.get(
  '/deals/:id',
  requirePerm('deals:view'),
  asyncHandler(async (req, res) => {
    const auth = getAuth(req);
    const d = await getEntityScoped(auth, 'deal', req.params.id);
    const row = await dealQuery().select(...DEAL_COLS, 'lr.name as lost_reason_name', 'd.lost_note').leftJoin('lost_reasons as lr', 'lr.id', 'd.lost_reason_id').where('d.id', d.id).first();
    const [history, stages, counts] = await Promise.all([
      db('deal_stage_history as h').join('pipeline_stages as t', 't.id', 'h.to_stage_id').leftJoin('pipeline_stages as f', 'f.id', 'h.from_stage_id').leftJoin('users as u', 'u.id', 'h.changed_by')
        .where('h.deal_id', d.id).orderBy('h.id', 'desc').select('h.id', 'f.name as from_stage', 't.name as to_stage', 'h.changed_at', 'u.name as changed_by_name'),
      db('pipeline_stages').where({ pipeline_id: d.pipeline_id }).orderBy('position').select('id', 'name', 'position', 'probability', 'is_won', 'is_lost', 'is_on_hold'),
      Promise.all([
        db('notes').where({ entity_type: 'deal', entity_id: d.id }).whereNull('deleted_at').count({ c: '*' }).first(),
        db('follow_ups').where({ entity_type: 'deal', entity_id: d.id, status: 'pending' }).whereNull('deleted_at').count({ c: '*' }).first(),
        db('attachments').where({ entity_type: 'deal', entity_id: d.id }).whereNull('deleted_at').count({ c: '*' }).first(),
      ]),
    ]);
    res.json({ data: { ...maskValues(auth, row), stageHistory: history, stages, counts: { notes: Number((counts[0] as any).c), pendingFollowUps: Number((counts[1] as any).c), attachments: Number((counts[2] as any).c) } } });
  }),
);

dealsRouter.patch(
  '/deals/:id',
  requirePerm('deals:update'),
  asyncHandler(async (req, res) => {
    const auth = getAuth(req);
    const d = await getEntityScoped(auth, 'deal', req.params.id, 'deals:update');
    const b = parse(dealBody.partial().omit({ contactId: true, pipelineId: true, stageId: true }), req.body);
    if (b.ownerId !== undefined && b.ownerId !== d.owner_id && !has(auth, 'leads:assign')) throw forbidden('You cannot reassign deals');
    const patch = { ...toDb(b), updated_by: auth.userId };
    await db('deals').where({ id: d.id }).update(patch);
    await logActivity({ entityType: 'deal', entityId: d.id, actorId: auth.userId, type: 'updated', summary: `Updated ${Object.keys(b).join(', ')}` });
    await audit(auth, 'deal.update', 'deal', d.id, d, patch);
    res.json({ data: maskValues(auth, await dealQuery().select(DEAL_COLS).where('d.id', d.id).first()) });
  }),
);

dealsRouter.post(
  '/deals/:id/stage',
  requirePerm('deals:stage'),
  asyncHandler(async (req, res) => {
    const auth = getAuth(req);
    const b = parse(z.object({
      stageId: z.number().int().positive(),
      lostReasonId: z.number().int().positive().nullable().optional(),
      lostNote: z.string().trim().max(500).nullable().optional(),
      reviewDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
    }), req.body);
    const d = await getEntityScoped(auth, 'deal', req.params.id, 'deals:stage');
    await moveDealStage(d.id, b.stageId, { ...b, actorId: auth.userId });
    await audit(auth, 'deal.stage', 'deal', d.id, { stageId: d.stage_id }, { stageId: b.stageId });
    res.json({ data: maskValues(auth, await dealQuery().select(DEAL_COLS).where('d.id', d.id).first()) });
  }),
);

dealsRouter.post(
  '/deals/:id/won',
  requirePerm('deals:stage'),
  asyncHandler(async (req, res) => {
    const auth = getAuth(req);
    const d = await getEntityScoped(auth, 'deal', req.params.id, 'deals:stage');
    const won = await db('pipeline_stages').where({ pipeline_id: d.pipeline_id, is_won: 1 }).first();
    if (!won) throw unprocessable('The pipeline has no Won stage', null, 'NO_PIPELINE');
    if (d.stage_id !== won.id) await moveDealStage(d.id, won.id, { actorId: auth.userId });
    await audit(auth, 'deal.won', 'deal', d.id);
    res.json({ data: maskValues(auth, await dealQuery().select(DEAL_COLS).where('d.id', d.id).first()) });
  }),
);

dealsRouter.get(
  '/deals/:id/timeline',
  requirePerm('deals:view'),
  asyncHandler(async (req, res) => {
    const d = await getEntityScoped(getAuth(req), 'deal', req.params.id);
    res.json(await getTimeline('deal', d.id, { ...pageParams(req), limit: Math.min(200, Number(req.query.limit) || 50) }, typesFilter(req.query.type)));
  }),
);

dealsRouter.delete(
  '/deals/:id',
  requirePerm('deals:delete'),
  asyncHandler(async (req, res) => {
    const auth = getAuth(req);
    const d = await getEntityScoped(auth, 'deal', req.params.id, 'deals:delete');
    await db('deals').where({ id: d.id }).update({ deleted_at: new Date(), updated_by: auth.userId });
    await audit(auth, 'deal.delete', 'deal', d.id, d, null);
    res.json({ data: { ok: true } });
  }),
);

// ------------------------------------------------------------------ pipelines (readable by all, editable by settings:manage)
dealsRouter.get(
  '/pipelines',
  asyncHandler(async (_req, res) => {
    const pipelines = await db('pipelines').whereNull('deleted_at').orderBy('id');
    const stages = await db('pipeline_stages').orderBy('position');
    res.json({ data: pipelines.map((p: any) => ({ ...p, stages: stages.filter((s: any) => s.pipeline_id === p.id) })) });
  }),
);

dealsRouter.get(
  '/pipelines/:id/stages',
  asyncHandler(async (req, res) => {
    res.json({ data: await db('pipeline_stages').where({ pipeline_id: req.params.id }).orderBy('position') });
  }),
);

const stageBody = z.object({
  name: z.string().trim().min(1).max(80),
  probability: z.number().int().min(0).max(100).optional(),
  isWon: z.boolean().optional(),
  isLost: z.boolean().optional(),
  isOnHold: z.boolean().optional(),
  exitCriteria: z.string().trim().max(255).nullable().optional(),
});

dealsRouter.post(
  '/pipelines',
  requirePerm('settings:manage'),
  asyncHandler(async (req, res) => {
    const auth = getAuth(req);
    const b = parse(z.object({ name: z.string().trim().min(1).max(120), isDefault: z.boolean().optional() }), req.body);
    const id = await db.transaction(async (trx) => {
      if (b.isDefault) await trx('pipelines').update({ is_default: 0 });
      const [pid] = await trx('pipelines').insert({ uuid: uuid(), name: b.name, is_default: b.isDefault ? 1 : 0 });
      await trx('pipeline_stages').insert([
        { uuid: uuid(), pipeline_id: pid, name: 'New', position: 1, probability: 10 },
        { uuid: uuid(), pipeline_id: pid, name: 'Won', position: 2, probability: 100, is_won: 1 },
        { uuid: uuid(), pipeline_id: pid, name: 'Lost', position: 3, probability: 0, is_lost: 1 },
      ]);
      return pid;
    });
    await audit(auth, 'pipeline.create', 'pipeline', id, null, b);
    res.status(201).json({ data: { id } });
  }),
);

dealsRouter.post(
  '/pipelines/:id/stages',
  requirePerm('settings:manage'),
  asyncHandler(async (req, res) => {
    const auth = getAuth(req);
    const b = parse(stageBody, req.body);
    const p = await db('pipelines').where({ id: req.params.id }).whereNull('deleted_at').first();
    if (!p) throw notFound('Pipeline');
    const max: any = await db('pipeline_stages').where({ pipeline_id: p.id }).max({ m: 'position' }).first();
    const [id] = await db('pipeline_stages').insert({ uuid: uuid(), pipeline_id: p.id, ...toDb(b), position: Number(max?.m ?? 0) + 1 });
    await audit(auth, 'pipeline_stage.create', 'pipeline_stage', id, null, b);
    res.status(201).json({ data: await db('pipeline_stages').where({ id }).first() });
  }),
);

dealsRouter.patch(
  '/pipelines/:id/stages/:stageId',
  requirePerm('settings:manage'),
  asyncHandler(async (req, res) => {
    const auth = getAuth(req);
    const b = parse(stageBody.partial(), req.body);
    const s = await db('pipeline_stages').where({ id: req.params.stageId, pipeline_id: req.params.id }).first();
    if (!s) throw notFound('Stage');
    await db('pipeline_stages').where({ id: s.id }).update(toDb(b));
    await audit(auth, 'pipeline_stage.update', 'pipeline_stage', s.id, s, b);
    res.json({ data: await db('pipeline_stages').where({ id: s.id }).first() });
  }),
);

dealsRouter.post(
  '/pipelines/:id/stages/reorder',
  requirePerm('settings:manage'),
  asyncHandler(async (req, res) => {
    const auth = getAuth(req);
    const b = parse(z.object({ stageIds: z.array(z.number().int().positive()).min(1) }), req.body);
    const existing = (await db('pipeline_stages').where({ pipeline_id: req.params.id }).select('id')).map((r: any) => r.id as number);
    if (existing.length !== b.stageIds.length || !existing.every((id) => b.stageIds.includes(id))) throw badRequest('Provide every stage of the pipeline exactly once');
    await db.transaction(async (trx) => {
      for (let i = 0; i < b.stageIds.length; i++) await trx('pipeline_stages').where({ id: b.stageIds[i] }).update({ position: i + 1 });
    });
    await audit(auth, 'pipeline_stage.reorder', 'pipeline', Number(req.params.id), null, b);
    res.json({ data: { ok: true } });
  }),
);

dealsRouter.delete(
  '/pipelines/:id/stages/:stageId',
  requirePerm('settings:manage'),
  asyncHandler(async (req, res) => {
    const auth = getAuth(req);
    const s = await db('pipeline_stages').where({ id: req.params.stageId, pipeline_id: req.params.id }).first();
    if (!s) throw notFound('Stage');
    const used = await db('deals').where({ stage_id: s.id }).whereNull('deleted_at').count({ c: '*' }).first();
    if (Number((used as any).c) > 0) throw conflict('Move the deals out of this stage first', null, 'STAGE_IN_USE');
    const inHistory = await db('deal_stage_history').where({ to_stage_id: s.id }).first();
    if (inHistory) throw conflict('This stage appears in deal history and cannot be deleted', null, 'STAGE_IN_USE');
    await db('pipeline_stages').where({ id: s.id }).del();
    await audit(auth, 'pipeline_stage.delete', 'pipeline_stage', s.id, s, null);
    res.json({ data: { ok: true } });
  }),
);
