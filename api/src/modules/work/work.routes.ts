import { Router, Request } from 'express';
import { z } from 'zod';
import multer from 'multer';
import fs from 'fs';
import path from 'path';
import { db } from '../../db/knex';
import { config } from '../../config';
import {
  asyncHandler, getAuth, requirePerm, parse, pageParams, paginate, applySort, scopeUserIds, applyScope, has, qList, AuthCtx,
} from '../../core/context';
import { badRequest, forbidden, notFound, unprocessable } from '../../core/errors';
import { uuid, toDate, likeEscape } from '../../core/util';
import { audit } from '../../core/audit';
import { logActivity, EntityType } from '../../core/activity';
import { getEntityScoped, isEntityType } from '../../core/access';
import { toDb } from '../../core/case';
import { createFollowUp, recomputeNextFollowUp, friendlyTime } from './followups.service';
import { getTimeline, typesFilter } from './timeline';

export const workRouter = Router();

const entityTypeSchema = z.enum(['lead', 'contact', 'company', 'deal']);

function dayRange(tzOffsetMinutes: number): [Date, Date] {
  const nowLocal = new Date(Date.now() - tzOffsetMinutes * 60_000);
  const startLocal = Date.UTC(nowLocal.getUTCFullYear(), nowLocal.getUTCMonth(), nowLocal.getUTCDate());
  const start = new Date(startLocal + tzOffsetMinutes * 60_000);
  return [start, new Date(start.getTime() + 86_400_000)];
}

// ====================================================================== follow-ups
const FU_COLS = [
  'f.id', 'f.uuid', 'f.entity_type', 'f.entity_id', 'f.assigned_to', 'u.name as assigned_to_name', 'f.due_at', 'f.type', 'f.notes', 'f.status', 'f.outcome',
  'f.completed_at', 'f.created_at',
  db.raw("CASE f.entity_type WHEN 'lead' THEN l.title WHEN 'deal' THEN d.title END as entity_title"),
  db.raw("CASE f.entity_type WHEN 'lead' THEN CONCAT(lc.first_name, ' ', COALESCE(lc.last_name, '')) WHEN 'deal' THEN CONCAT(dc.first_name, ' ', COALESCE(dc.last_name, '')) END as contact_name"),
  db.raw("CASE f.entity_type WHEN 'lead' THEN lc.phone_e164 WHEN 'deal' THEN dc.phone_e164 END as contact_phone"),
  db.raw("CASE f.entity_type WHEN 'lead' THEN l.status END as lead_status"),
];

function followUpQuery() {
  return db('follow_ups as f')
    .join('users as u', 'u.id', 'f.assigned_to')
    .leftJoin('leads as l', function () { this.on('l.id', 'f.entity_id').andOn('f.entity_type', db.raw('?', ['lead'])); })
    .leftJoin('contacts as lc', 'lc.id', 'l.contact_id')
    .leftJoin('deals as d', function () { this.on('d.id', 'f.entity_id').andOn('f.entity_type', db.raw('?', ['deal'])); })
    .leftJoin('contacts as dc', 'dc.id', 'd.contact_id')
    .whereNull('f.deleted_at');
}

workRouter.get(
  '/follow-ups',
  requirePerm('followups:view'),
  asyncHandler(async (req, res) => {
    const auth = getAuth(req);
    const p = pageParams(req);
    const qb = followUpQuery().select(FU_COLS);
    applyScope(qb, await scopeUserIds(auth, 'followups:view'), 'f.assigned_to');
    const assigned = qList(req.query.assignedTo);
    if (assigned.length) qb.whereIn('f.assigned_to', assigned.map((a) => (a === 'me' ? auth.userId : Number(a))));
    const [start, end] = dayRange(Number(req.query.tzOffset ?? 0) || 0);
    const view = String(req.query.view ?? '');
    if (view === 'overdue') qb.where('f.status', 'pending').where('f.due_at', '<', new Date());
    else if (view === 'today') qb.where('f.status', 'pending').where('f.due_at', '>=', start).where('f.due_at', '<', end);
    else if (view === 'upcoming') qb.where('f.status', 'pending').where('f.due_at', '>=', end);
    else if (view === 'done') qb.where('f.status', 'done');
    const status = qList(req.query.status);
    if (status.length) qb.whereIn('f.status', status);
    if (isEntityType(req.query.entityType) && req.query.entityId) qb.where({ 'f.entity_type': String(req.query.entityType), 'f.entity_id': Number(req.query.entityId) });
    if (req.query.from) qb.where('f.due_at', '>=', new Date(String(req.query.from)));
    if (req.query.to) qb.where('f.due_at', '<=', new Date(String(req.query.to)));
    applySort(qb, p.sort ?? (view === 'done' ? '-due_at' : 'due_at'), { due_at: 'f.due_at', created_at: 'f.created_at' }, ['f.id', 'asc']);
    res.json(await paginate(qb, p));
  }),
);

const followUpBody = z.object({
  entityType: z.enum(['lead', 'deal']),
  entityId: z.number().int().positive(),
  dueAt: z.string().datetime({ offset: true }),
  type: z.enum(['call', 'email', 'meeting', 'whatsapp', 'site_visit']).optional(),
  notes: z.string().trim().max(1000).nullable().optional(),
  assignedTo: z.number().int().positive().optional(),
});

workRouter.post(
  '/follow-ups',
  requirePerm('followups:create'),
  asyncHandler(async (req, res) => {
    const auth = getAuth(req);
    const b = parse(followUpBody, req.body);
    const entity = await getEntityScoped(auth, b.entityType, b.entityId, b.entityType === 'lead' ? 'leads:update' : 'deals:update');
    if (b.entityType === 'lead' && ['Lost', 'Converted', 'Unqualified', 'Duplicate'].includes(entity.status)) throw unprocessable(`A ${entity.status} lead cannot have follow-ups`, null, 'LEAD_CLOSED');
    const assignedTo = b.assignedTo ?? entity.owner_id ?? auth.userId;
    if (assignedTo !== auth.userId && assignedTo !== entity.owner_id && !has(auth, 'leads:assign')) throw forbidden('You cannot assign follow-ups to other users');
    const id = await db.transaction((trx) =>
      createFollowUp(trx, { entityType: b.entityType, entityId: b.entityId, assignedTo, dueAt: new Date(b.dueAt), type: b.type, notes: b.notes, createdBy: auth.userId }),
    );
    res.status(201).json({ data: await followUpQuery().select(FU_COLS).where('f.id', id).first() });
  }),
);

async function loadFollowUp(auth: AuthCtx, id: string | number, perm: string) {
  const ids = await scopeUserIds(auth, perm);
  const qb = db('follow_ups as f').where('f.id', id).whereNull('f.deleted_at').select('f.*');
  applyScope(qb, ids, 'f.assigned_to');
  const row = await qb.first();
  if (!row) throw notFound('Follow-up');
  return row;
}

workRouter.patch(
  '/follow-ups/:id',
  requirePerm('followups:update'),
  asyncHandler(async (req, res) => {
    const auth = getAuth(req);
    const b = parse(followUpBody.pick({ type: true, notes: true }).extend({ dueAt: z.string().datetime({ offset: true }).optional(), assignedTo: z.number().int().positive().optional() }), req.body);
    const f = await loadFollowUp(auth, req.params.id, 'followups:update');
    if (f.status !== 'pending') throw unprocessable('Only pending follow-ups can be edited', null, 'NOT_PENDING');
    if (b.assignedTo !== undefined && b.assignedTo !== f.assigned_to && !has(auth, 'leads:assign')) throw forbidden('You cannot reassign follow-ups');
    const patch: Record<string, unknown> = { updated_by: auth.userId };
    if (b.dueAt) patch.due_at = new Date(b.dueAt);
    if (b.type) patch.type = b.type;
    if (b.notes !== undefined) patch.notes = b.notes;
    if (b.assignedTo) patch.assigned_to = b.assignedTo;
    if (b.dueAt) patch.reminded_at = null;
    await db.transaction(async (trx) => {
      await trx('follow_ups').where({ id: f.id }).update(patch);
      await recomputeNextFollowUp(trx, f.entity_type, f.entity_id);
      if (b.dueAt) await logActivity({ entityType: f.entity_type, entityId: f.entity_id, actorId: auth.userId, type: 'followup_rescheduled', summary: `Follow-up rescheduled to ${await friendlyTime(new Date(b.dueAt))}`, metadata: { followUpId: f.id } }, trx);
    });
    res.json({ data: await followUpQuery().select(FU_COLS).where('f.id', f.id).first() });
  }),
);

/** Log the outcome and schedule the next step in one call, so no lead is left without a next action. */
workRouter.post(
  '/follow-ups/:id/complete',
  requirePerm('followups:update'),
  asyncHandler(async (req, res) => {
    const auth = getAuth(req);
    const b = parse(
      z.object({
        outcome: z.string().trim().min(1, 'Outcome is required').max(1000),
        status: z.enum(['done', 'missed']).optional(),
        next: z.object({ dueAt: z.string().datetime({ offset: true }), type: z.enum(['call', 'email', 'meeting', 'whatsapp', 'site_visit']).optional(), notes: z.string().trim().max(1000).nullable().optional() }).optional(),
      }),
      req.body,
    );
    const f = await loadFollowUp(auth, req.params.id, 'followups:update');
    if (f.status !== 'pending') throw unprocessable('This follow-up is already closed', null, 'NOT_PENDING');
    const finalStatus = b.status ?? 'done';

    await db.transaction(async (trx) => {
      if (f.entity_type === 'lead') {
        const lead = await trx('leads').where({ id: f.entity_id }).forUpdate().first();
        if (lead && ['Contacted', 'Qualifying', 'Nurturing'].includes(lead.status) && !b.next) {
          const others = await trx('follow_ups').where({ entity_type: 'lead', entity_id: lead.id, status: 'pending' }).whereNot({ id: f.id }).whereNull('deleted_at').count({ c: '*' }).first();
          if (Number((others as any).c) === 0) throw unprocessable(`A ${lead.status} lead needs a next follow-up date`, { field: 'next' }, 'FOLLOW_UP_REQUIRED');
        }
        if (lead && !lead.first_response_at && finalStatus === 'done') await trx('leads').where({ id: lead.id }).update({ first_response_at: new Date() });
      }
      await trx('follow_ups').where({ id: f.id }).update({ status: finalStatus, outcome: b.outcome, completed_at: new Date(), updated_by: auth.userId });
      await recomputeNextFollowUp(trx, f.entity_type, f.entity_id);
      await logActivity({ entityType: f.entity_type, entityId: f.entity_id, actorId: auth.userId, type: finalStatus === 'done' ? 'followup_completed' : 'followup_missed', summary: `Follow-up (${f.type}) ${finalStatus}: ${b.outcome}`, metadata: { followUpId: f.id } }, trx);
      if (b.next) {
        await createFollowUp(trx, { entityType: f.entity_type, entityId: f.entity_id, assignedTo: f.assigned_to, dueAt: new Date(b.next.dueAt), type: b.next.type ?? f.type, notes: b.next.notes, createdBy: auth.userId });
      }
    });
    res.json({ data: await followUpQuery().select(FU_COLS).where('f.id', f.id).first() });
  }),
);

// ====================================================================== tasks
const TASK_COLS = ['t.id', 't.uuid', 't.title', 't.description', 't.entity_type', 't.entity_id', 't.assigned_to', 'u.name as assigned_to_name', 't.due_at', 't.priority', 't.status', 't.completed_at', 't.created_by', 't.created_at'];
const taskQuery = () => db('tasks as t').join('users as u', 'u.id', 't.assigned_to').whereNull('t.deleted_at');

workRouter.get(
  '/tasks',
  requirePerm('tasks:view'),
  asyncHandler(async (req, res) => {
    const auth = getAuth(req);
    const p = pageParams(req);
    const qb = taskQuery().select(TASK_COLS);
    const ids = await scopeUserIds(auth, 'tasks:view');
    const scope = String(req.query.scope ?? 'mine');
    if (scope === 'mine') qb.where('t.assigned_to', auth.userId);
    else applyScope(qb, ids, 't.assigned_to'); // team / all, bounded by the role's data scope
    const status = qList(req.query.status);
    if (status.length) qb.whereIn('t.status', status);
    else if (req.query.open !== 'false') qb.whereIn('t.status', ['open', 'in_progress']);
    const [start, end] = dayRange(Number(req.query.tzOffset ?? 0) || 0);
    if (req.query.due === 'overdue') qb.where('t.due_at', '<', new Date());
    if (req.query.due === 'today') qb.where('t.due_at', '>=', start).where('t.due_at', '<', end);
    if (req.query.assignedTo) qb.where('t.assigned_to', Number(req.query.assignedTo));
    if (isEntityType(req.query.entityType) && req.query.entityId) qb.where({ 't.entity_type': String(req.query.entityType), 't.entity_id': Number(req.query.entityId) });
    if (p.q) qb.where('t.title', 'like', `%${likeEscape(p.q)}%`);
    applySort(qb, p.sort ?? 'due_at', { due_at: 't.due_at', priority: 't.priority', created_at: 't.created_at', title: 't.title' }, ['t.id', 'desc']);
    res.json(await paginate(qb, p));
  }),
);

const taskBody = z.object({
  title: z.string().trim().min(1).max(255),
  description: z.string().trim().max(5000).nullable().optional(),
  entityType: entityTypeSchema.nullable().optional(),
  entityId: z.number().int().positive().nullable().optional(),
  assignedTo: z.number().int().positive().optional(),
  dueAt: z.string().datetime({ offset: true }).nullable().optional(),
  priority: z.enum(['low', 'medium', 'high', 'urgent']).optional(),
  status: z.enum(['open', 'in_progress', 'done', 'cancelled']).optional(),
});

async function loadTask(auth: AuthCtx, id: string | number, perm: string) {
  const qb = db('tasks as t').where('t.id', id).whereNull('t.deleted_at').select('t.*');
  applyScope(qb, await scopeUserIds(auth, perm), 't.assigned_to');
  const row = await qb.first();
  if (!row) throw notFound('Task');
  return row;
}

workRouter.post(
  '/tasks',
  requirePerm('tasks:create'),
  asyncHandler(async (req, res) => {
    const auth = getAuth(req);
    const b = parse(taskBody, req.body);
    if ((b.entityType && !b.entityId) || (!b.entityType && b.entityId)) throw badRequest('entityType and entityId go together');
    if (b.entityType) await getEntityScoped(auth, b.entityType, b.entityId!);
    const assignedTo = b.assignedTo ?? auth.userId;
    if (assignedTo !== auth.userId) {
      const ids = await scopeUserIds(auth, 'tasks:create');
      if (ids !== null && !ids.includes(assignedTo)) throw forbidden('You can only assign tasks within your scope');
    }
    const [id] = await db('tasks').insert({
      uuid: uuid(), title: b.title, description: b.description ?? null, entity_type: b.entityType ?? null, entity_id: b.entityId ?? null,
      assigned_to: assignedTo, due_at: toDate(b.dueAt), priority: b.priority ?? 'medium', status: 'open', created_by: auth.userId, updated_by: auth.userId,
    });
    if (b.entityType) await logActivity({ entityType: b.entityType, entityId: b.entityId!, actorId: auth.userId, type: 'task_created', summary: `Task added: ${b.title}`, metadata: { taskId: id } });
    res.status(201).json({ data: await taskQuery().select(TASK_COLS).where('t.id', id).first() });
  }),
);

workRouter.get(
  '/tasks/:id',
  requirePerm('tasks:view'),
  asyncHandler(async (req, res) => {
    const t = await loadTask(getAuth(req), req.params.id, 'tasks:view');
    res.json({ data: await taskQuery().select(TASK_COLS).where('t.id', t.id).first() });
  }),
);

workRouter.patch(
  '/tasks/:id',
  requirePerm('tasks:update'),
  asyncHandler(async (req, res) => {
    const auth = getAuth(req);
    const t = await loadTask(auth, req.params.id, 'tasks:update');
    const b = parse(taskBody.partial().omit({ entityType: true, entityId: true }), req.body);
    const patch: Record<string, unknown> = { ...toDb({ ...b, dueAt: undefined }), updated_by: auth.userId };
    if (b.dueAt !== undefined) { patch.due_at = toDate(b.dueAt); patch.reminded_at = null; }
    if (b.status === 'done') patch.completed_at = new Date();
    if (b.status && b.status !== 'done') patch.completed_at = null;
    if (b.assignedTo !== undefined && b.assignedTo !== t.assigned_to) {
      const ids = await scopeUserIds(auth, 'tasks:update');
      if (ids !== null && !ids.includes(b.assignedTo)) throw forbidden('You can only assign tasks within your scope');
    }
    await db('tasks').where({ id: t.id }).update(patch);
    res.json({ data: await taskQuery().select(TASK_COLS).where('t.id', t.id).first() });
  }),
);

workRouter.post(
  '/tasks/:id/complete',
  requirePerm('tasks:update'),
  asyncHandler(async (req, res) => {
    const auth = getAuth(req);
    const t = await loadTask(auth, req.params.id, 'tasks:update');
    await db('tasks').where({ id: t.id }).update({ status: 'done', completed_at: new Date(), updated_by: auth.userId });
    if (t.entity_type) await logActivity({ entityType: t.entity_type, entityId: t.entity_id, actorId: auth.userId, type: 'task_completed', summary: `Task completed: ${t.title}`, metadata: { taskId: t.id } });
    res.json({ data: await taskQuery().select(TASK_COLS).where('t.id', t.id).first() });
  }),
);

workRouter.delete(
  '/tasks/:id',
  requirePerm('tasks:delete'),
  asyncHandler(async (req, res) => {
    const auth = getAuth(req);
    const t = await loadTask(auth, req.params.id, 'tasks:delete');
    await db('tasks').where({ id: t.id }).update({ deleted_at: new Date(), updated_by: auth.userId });
    await audit(auth, 'task.delete', 'task', t.id, t, null);
    res.json({ data: { ok: true } });
  }),
);

// ====================================================================== notes
function entityFromQuery(req: Request): { type: EntityType; id: number } {
  const type = req.query.entityType;
  const id = Number(req.query.entityId);
  if (!isEntityType(type) || !Number.isInteger(id) || id <= 0) throw badRequest('entityType and entityId are required');
  return { type, id };
}

workRouter.get(
  '/notes',
  requirePerm('notes:view'),
  asyncHandler(async (req, res) => {
    const auth = getAuth(req);
    const e = entityFromQuery(req);
    await getEntityScoped(auth, e.type, e.id);
    const rows = await db('notes as n').leftJoin('users as u', 'u.id', 'n.created_by').where({ 'n.entity_type': e.type, 'n.entity_id': e.id }).whereNull('n.deleted_at')
      .orderBy('n.is_pinned', 'desc').orderBy('n.id', 'desc').select('n.id', 'n.uuid', 'n.body', 'n.is_pinned', 'n.created_by', 'u.name as created_by_name', 'n.created_at', 'n.updated_at');
    res.json({ data: rows });
  }),
);

workRouter.post(
  '/notes',
  requirePerm('notes:create'),
  asyncHandler(async (req, res) => {
    const auth = getAuth(req);
    const b = parse(z.object({ entityType: entityTypeSchema, entityId: z.number().int().positive(), body: z.string().trim().min(1).max(10_000), isPinned: z.boolean().optional() }), req.body);
    await getEntityScoped(auth, b.entityType, b.entityId);
    const [id] = await db('notes').insert({ uuid: uuid(), entity_type: b.entityType, entity_id: b.entityId, body: b.body, is_pinned: b.isPinned ? 1 : 0, created_by: auth.userId, updated_by: auth.userId });
    await logActivity({ entityType: b.entityType, entityId: b.entityId, actorId: auth.userId, type: 'note_added', summary: `Note: ${b.body.replace(/\s+/g, ' ').slice(0, 200)}`, metadata: { noteId: id } });
    res.status(201).json({ data: await db('notes as n').leftJoin('users as u', 'u.id', 'n.created_by').where('n.id', id).select('n.id', 'n.body', 'n.is_pinned', 'n.created_by', 'u.name as created_by_name', 'n.created_at').first() });
  }),
);

async function loadNote(auth: AuthCtx, id: string, perm: string) {
  const ids = await scopeUserIds(auth, perm);
  const n = await db('notes').where({ id }).whereNull('deleted_at').first();
  if (!n) throw notFound('Note');
  await getEntityScoped(auth, n.entity_type, n.entity_id);
  if (ids !== null && !ids.includes(n.created_by)) throw notFound('Note');
  return n;
}

workRouter.patch(
  '/notes/:id',
  requirePerm('notes:update'),
  asyncHandler(async (req, res) => {
    const auth = getAuth(req);
    const b = parse(z.object({ body: z.string().trim().min(1).max(10_000).optional(), isPinned: z.boolean().optional() }), req.body);
    const n = await loadNote(auth, req.params.id, 'notes:update');
    const patch: Record<string, unknown> = { updated_by: auth.userId };
    if (b.body !== undefined) patch.body = b.body;
    if (b.isPinned !== undefined) patch.is_pinned = b.isPinned ? 1 : 0;
    await db('notes').where({ id: n.id }).update(patch);
    res.json({ data: await db('notes').where({ id: n.id }).first() });
  }),
);

workRouter.delete(
  '/notes/:id',
  requirePerm('notes:delete'),
  asyncHandler(async (req, res) => {
    const auth = getAuth(req);
    const n = await loadNote(auth, req.params.id, 'notes:delete');
    await db('notes').where({ id: n.id }).update({ deleted_at: new Date(), updated_by: auth.userId });
    await audit(auth, 'note.delete', 'note', n.id, { body: n.body }, null);
    res.json({ data: { ok: true } });
  }),
);

// ====================================================================== activities (generic timeline)
workRouter.get(
  '/activities',
  asyncHandler(async (req, res) => {
    const auth = getAuth(req);
    const e = entityFromQuery(req);
    await getEntityScoped(auth, e.type, e.id);
    res.json(await getTimeline(e.type, e.id, { ...pageParams(req), limit: Math.min(200, Number(req.query.limit) || 50) }, typesFilter(req.query.type)));
  }),
);

// ====================================================================== communications (call / meeting / whatsapp log)
workRouter.get(
  '/communications',
  requirePerm('notes:view'),
  asyncHandler(async (req, res) => {
    const auth = getAuth(req);
    const e = entityFromQuery(req);
    await getEntityScoped(auth, e.type, e.id);
    res.json({
      data: await db('communications as m').leftJoin('users as u', 'u.id', 'm.user_id').where({ 'm.entity_type': e.type, 'm.entity_id': e.id }).whereNull('m.deleted_at')
        .orderBy('m.occurred_at', 'desc').select('m.*', 'u.name as user_name'),
    });
  }),
);

workRouter.post(
  '/communications',
  requirePerm('notes:create'),
  asyncHandler(async (req, res) => {
    const auth = getAuth(req);
    const b = parse(
      z.object({
        entityType: entityTypeSchema,
        entityId: z.number().int().positive(),
        channel: z.enum(['email', 'call', 'meeting', 'whatsapp', 'sms']),
        direction: z.enum(['inbound', 'outbound']).optional(),
        subject: z.string().trim().max(255).nullable().optional(),
        body: z.string().trim().max(10_000).nullable().optional(),
        duration: z.number().int().min(0).max(86_400).nullable().optional(),
        outcome: z.string().trim().max(255).nullable().optional(),
        occurredAt: z.string().datetime({ offset: true }).optional(),
        next: z.object({ dueAt: z.string().datetime({ offset: true }), type: z.enum(['call', 'email', 'meeting', 'whatsapp', 'site_visit']).optional(), notes: z.string().max(1000).nullable().optional() }).optional(),
      }),
      req.body,
    );
    const entity = await getEntityScoped(auth, b.entityType, b.entityId);
    const occurred = b.occurredAt ? new Date(b.occurredAt) : new Date();
    const direction = b.direction ?? 'outbound';
    const id = await db.transaction(async (trx) => {
      const [cid] = await trx('communications').insert({
        uuid: uuid(), entity_type: b.entityType, entity_id: b.entityId, channel: b.channel, direction, subject: b.subject ?? null, body: b.body ?? null,
        duration: b.duration ?? null, outcome: b.outcome ?? null, occurred_at: occurred, user_id: auth.userId,
      });
      await logActivity({
        entityType: b.entityType, entityId: b.entityId, actorId: auth.userId, type: `${b.channel}_logged`, occurredAt: occurred,
        summary: `${b.channel[0].toUpperCase() + b.channel.slice(1)} ${direction}${b.outcome ? ` - ${b.outcome}` : ''}${b.duration ? ` (${Math.round(b.duration / 60)} min)` : ''}`,
        metadata: { communicationId: cid },
      }, trx);
      // an outbound touch on a lead is the first response
      if (b.entityType === 'lead' && direction === 'outbound' && !entity.first_response_at) await trx('leads').where({ id: entity.id }).update({ first_response_at: occurred });
      if (b.next && (b.entityType === 'lead' || b.entityType === 'deal')) {
        await createFollowUp(trx, { entityType: b.entityType, entityId: b.entityId, assignedTo: entity.owner_id ?? auth.userId, dueAt: new Date(b.next.dueAt), type: b.next.type ?? 'call', notes: b.next.notes, createdBy: auth.userId });
      }
      return cid;
    });
    res.status(201).json({ data: await db('communications').where({ id }).first() });
  }),
);

// ====================================================================== attachments (S3-compatible storage can replace this driver)
const BLOCKED_EXT = new Set(['.exe', '.bat', '.cmd', '.com', '.scr', '.msi', '.js', '.vbs', '.ps1', '.sh', '.jar', '.dll', '.html', '.htm', '.svg', '.xhtml', '.php', '.phtml', '.hta', '.reg', '.lnk', '.jse', '.vbe', '.wsf', '.msc', '.pif', '.cpl', '.apk', '.bin', '.psm1']);
const uploadDir = path.resolve(config.UPLOAD_DIR);
fs.mkdirSync(uploadDir, { recursive: true });

const upload = multer({
  storage: multer.diskStorage({
    destination: uploadDir,
    filename: (_req, _file, cb) => cb(null, uuid()), // stored by key, never by user-supplied name
  }),
  limits: { fileSize: config.MAX_UPLOAD_MB * 1024 * 1024, files: 1 },
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    if (BLOCKED_EXT.has(ext)) return cb(badRequest(`Files of type ${ext} are not allowed`, null, 'FILE_TYPE_BLOCKED'));
    cb(null, true);
  },
});

workRouter.post(
  '/attachments',
  requirePerm('notes:create'),
  upload.single('file'),
  asyncHandler(async (req, res) => {
    const auth = getAuth(req);
    const file = req.file;
    try {
      if (!file) throw badRequest('Attach a file in the "file" field');
      const entityType = req.body.entityType;
      const entityId = Number(req.body.entityId);
      if (!isEntityType(entityType) || !Number.isInteger(entityId)) throw badRequest('entityType and entityId are required');
      await getEntityScoped(auth, entityType, entityId);
      const [id] = await db('attachments').insert({
        uuid: uuid(), entity_type: entityType, entity_id: entityId, file_key: file.filename,
        file_name: path.basename(file.originalname).slice(0, 255), mime: file.mimetype, size: file.size, uploaded_by: auth.userId,
      });
      await logActivity({ entityType, entityId, actorId: auth.userId, type: 'file_attached', summary: `File attached: ${path.basename(file.originalname)}`, metadata: { attachmentId: id } });
      res.status(201).json({ data: await db('attachments').where({ id }).select('id', 'uuid', 'file_name', 'mime', 'size', 'created_at').first() });
    } catch (e) {
      if (file) fs.promises.unlink(file.path).catch(() => undefined);
      throw e;
    }
  }),
);

workRouter.get(
  '/attachments',
  requirePerm('notes:view'),
  asyncHandler(async (req, res) => {
    const auth = getAuth(req);
    const e = entityFromQuery(req);
    await getEntityScoped(auth, e.type, e.id);
    res.json({
      data: await db('attachments as a').leftJoin('users as u', 'u.id', 'a.uploaded_by').where({ 'a.entity_type': e.type, 'a.entity_id': e.id }).whereNull('a.deleted_at')
        .orderBy('a.id', 'desc').select('a.id', 'a.file_name', 'a.mime', 'a.size', 'a.created_at', 'u.name as uploaded_by_name'),
    });
  }),
);

workRouter.get(
  '/attachments/:id',
  requirePerm('notes:view'),
  asyncHandler(async (req, res) => {
    const auth = getAuth(req);
    const a = await db('attachments').where({ id: req.params.id }).whereNull('deleted_at').first();
    if (!a) throw notFound('Attachment');
    await getEntityScoped(auth, a.entity_type, a.entity_id);
    const full = path.join(uploadDir, path.basename(a.file_key));
    if (!fs.existsSync(full)) throw notFound('File');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
    res.download(full, a.file_name);
  }),
);

workRouter.delete(
  '/attachments/:id',
  requirePerm('notes:delete'),
  asyncHandler(async (req, res) => {
    const auth = getAuth(req);
    const a = await db('attachments').where({ id: req.params.id }).whereNull('deleted_at').first();
    if (!a) throw notFound('Attachment');
    await getEntityScoped(auth, a.entity_type, a.entity_id);
    await db('attachments').where({ id: a.id }).update({ deleted_at: new Date() }); // soft delete: the file stays for recovery
    await audit(auth, 'attachment.delete', 'attachment', a.id, { file: a.file_name }, null);
    res.json({ data: { ok: true } });
  }),
);
