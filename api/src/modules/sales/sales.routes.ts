import { Router, Request } from 'express';
import { z } from 'zod';
import { db } from '../../db/knex';
import { asyncHandler, getAuth, requirePerm, parse, pageParams, paginate, scopeUserIds, applyScope, has, AuthCtx } from '../../core/context';
import { notFound, unprocessable, conflict } from '../../core/errors';
import { uuid } from '../../core/util';
import { audit } from '../../core/audit';
import { logActivity } from '../../core/activity';
import { getEntityScoped } from '../../core/access';
import { markLeadBooked, reopenBookedLead } from '../leads/leads.service';

export const salesRouter = Router();

const dateOnly = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a date');

/** Money is hidden from roles without deals:value (for example Marketing). */
function hideMoney<T extends Record<string, any>>(auth: AuthCtx, row: T): T {
  if (has(auth, 'deals:value')) return row;
  const { total_price: _t, booking_amount: _b, value: _v, paid: _p, balance: _l, amount: _a, ...rest } = row as any;
  return rest as T;
}

/** A booking row for the API: adds what is still to be paid. */
const present = (auth: AuthCtx, row: any) =>
  hideMoney(auth, { ...row, paid: Number(row.paid ?? 0), balance: Number(row.total_price) - Number(row.paid ?? 0) });

const PAID_SQL = '(SELECT COALESCE(SUM(p.amount), 0) FROM booking_payments p WHERE p.booking_id = b.id AND p.deleted_at IS NULL)';
const paidColumn = () => db.raw(`${PAID_SQL} as paid`);

const bookingQuery = () =>
  db('bookings as b')
    .join('leads as l', 'l.id', 'b.lead_id')
    .join('contacts as c', 'c.id', 'b.contact_id')
    .leftJoin('services as s', 's.id', 'b.service_id')
    .leftJoin('users as u', 'u.id', 'b.sold_by')
    .whereNull('l.deleted_at');

const BOOKING_COLS = [
  'b.id', 'b.lead_id', 'b.service_id', 's.name as product_name', 'b.unit_no', 'b.total_price', 'b.booking_amount', 'b.booking_date',
  'b.notes', 'b.status', 'b.cancel_reason', 'b.sold_by', 'u.name as sold_by_name', 'c.first_name', 'c.last_name', 'c.phone_e164', 'c.email',
];

// ------------------------------------------------------------------ bookings
salesRouter.get(
  '/bookings',
  requirePerm('leads:view'),
  asyncHandler(async (req, res) => {
    const auth = getAuth(req);
    const p = pageParams(req);
    const qb = bookingQuery().select(...BOOKING_COLS, paidColumn()).orderBy('b.booking_date', 'desc').orderBy('b.id', 'desc');
    applyScope(qb, await scopeUserIds(auth, 'leads:view'), 'l.owner_id');
    if (req.query.leadId) qb.where('b.lead_id', Number(req.query.leadId));
    if (req.query.serviceId) qb.where('b.service_id', Number(req.query.serviceId));
    if (req.query.status) qb.where('b.status', String(req.query.status));
    if (req.query.from) qb.where('b.booking_date', '>=', String(req.query.from));
    if (req.query.to) qb.where('b.booking_date', '<=', String(req.query.to));
    // payment=paid: fully paid; payment=pending: balance still to collect (only for roles that may see money)
    if (has(auth, 'deals:value') && (req.query.payment === 'paid' || req.query.payment === 'pending')) {
      qb.where('b.status', 'booked').whereRaw(`${PAID_SQL} ${req.query.payment === 'paid' ? '>=' : '<'} b.total_price`);
    }
    res.json(await paginate(qb, p, (r) => present(auth, r)));
  }),
);

salesRouter.post(
  '/bookings',
  requirePerm('leads:convert'),
  asyncHandler(async (req, res) => {
    const auth = getAuth(req);
    const b = parse(z.object({
      leadId: z.number().int().positive(),
      serviceId: z.number().int().positive().nullable().optional(),
      unitNo: z.string().trim().min(1, 'Enter the plot / villa number').max(60),
      totalPrice: z.number().positive('Enter the total price'),
      bookingAmount: z.number().nonnegative().optional(),
      bookingDate: dateOnly,
      paymentMode: z.enum(['cash', 'cheque', 'bank', 'upi', 'other']).optional(), // how the booking amount was paid
      paymentReference: z.string().trim().max(120).nullable().optional(),
      notes: z.string().trim().max(1000).nullable().optional(),
    }), req.body);
    if ((b.bookingAmount ?? 0) > b.totalPrice) throw unprocessable('Booking amount cannot be more than the total price', null, 'AMOUNT');
    const lead = await getEntityScoped(auth, 'lead', b.leadId, 'leads:convert');
    const serviceId = b.serviceId ?? lead.service_id ?? null;

    const id = await db.transaction(async (trx) => {
      // lock the product row so two people cannot book the same unit at the same moment
      if (serviceId) await trx('services').where({ id: serviceId }).forUpdate().first();
      const taken = await trx('bookings').where({ service_id: serviceId, status: 'booked' }).whereRaw('LOWER(unit_no) = ?', [b.unitNo.toLowerCase()]).first();
      if (taken) throw conflict(`Unit ${b.unitNo} is already booked`, null, 'UNIT_TAKEN');
      const locked = await markLeadBooked(trx, lead.id, auth.userId);
      const [bookingId] = await trx('bookings').insert({
        uuid: uuid(), lead_id: lead.id, contact_id: locked.contact_id, service_id: serviceId, unit_no: b.unitNo, total_price: b.totalPrice,
        booking_amount: b.bookingAmount ?? 0, booking_date: b.bookingDate, notes: b.notes ?? null, sold_by: locked.owner_id ?? auth.userId,
        created_by: auth.userId, updated_by: auth.userId,
      });
      if (b.bookingAmount) await trx('booking_payments').insert({ booking_id: bookingId, amount: b.bookingAmount, paid_on: b.bookingDate, mode: b.paymentMode ?? 'other', reference: b.paymentReference ?? null, created_by: auth.userId });
      await logActivity({ entityType: 'lead', entityId: lead.id, actorId: auth.userId, type: 'booked', summary: `Unit ${b.unitNo} booked`, metadata: { bookingId } }, trx);
      return bookingId;
    });
    await audit(auth, 'booking.create', 'booking', id, null, { leadId: lead.id, unitNo: b.unitNo, totalPrice: b.totalPrice });
    res.status(201).json({ data: present(auth, await bookingQuery().select(...BOOKING_COLS, paidColumn()).where('b.id', id).first()) });
  }),
);

// ------------------------------------------------------------------ payments against a booking
/** The booking if the caller may see it under `perm`, else 404. */
async function loadBooking(auth: AuthCtx, id: string | number, perm: string) {
  const booking = await db('bookings').where({ id }).first();
  if (!booking) throw notFound('Booking');
  await getEntityScoped(auth, 'lead', booking.lead_id, perm);
  return booking;
}

const paymentsOf = (bookingId: number) =>
  db('booking_payments as p').leftJoin('users as u', 'u.id', 'p.created_by').where('p.booking_id', bookingId).whereNull('p.deleted_at')
    .orderBy('p.paid_on').orderBy('p.id').select('p.id', 'p.amount', 'p.paid_on', 'p.mode', 'p.reference', 'u.name as received_by');

salesRouter.get(
  '/bookings/:id/payments',
  requirePerm('leads:view'),
  asyncHandler(async (req, res) => {
    const auth = getAuth(req);
    const booking = await loadBooking(auth, req.params.id, 'leads:view');
    const row = await bookingQuery().select(...BOOKING_COLS, paidColumn()).where('b.id', booking.id).first();
    res.json({ data: { booking: present(auth, row), payments: (await paymentsOf(booking.id)).map((p: any) => hideMoney(auth, p)) } });
  }),
);

salesRouter.post(
  '/bookings/:id/payments',
  requirePerm('leads:convert'),
  asyncHandler(async (req, res) => {
    const auth = getAuth(req);
    const b = parse(z.object({
      amount: z.number().positive('Enter the amount'),
      paidOn: dateOnly,
      mode: z.enum(['cash', 'cheque', 'bank', 'upi', 'other']),
      reference: z.string().trim().max(120).nullable().optional(),
    }), req.body);
    const found = await loadBooking(auth, req.params.id, 'leads:convert');
    const id = await db.transaction(async (trx) => {
      const booking = await trx('bookings').where({ id: found.id }).forUpdate().first(); // two entries at once must not overshoot
      if (booking.status !== 'booked') throw unprocessable('This booking is cancelled', null, 'CANCELLED');
      const sum: any = await trx('booking_payments').where({ booking_id: booking.id }).whereNull('deleted_at').sum({ paid: 'amount' }).first();
      const balance = Number(booking.total_price) - Number(sum?.paid ?? 0);
      if (b.amount > balance) throw unprocessable(`Only ${balance.toLocaleString('en-IN')} is left to pay`, { balance }, 'AMOUNT');
      const [paymentId] = await trx('booking_payments').insert({ booking_id: booking.id, amount: b.amount, paid_on: b.paidOn, mode: b.mode, reference: b.reference ?? null, created_by: auth.userId });
      await logActivity({ entityType: 'lead', entityId: booking.lead_id, actorId: auth.userId, type: 'payment_received', summary: `Payment received for unit ${booking.unit_no}`, metadata: { paymentId } }, trx);
      return paymentId;
    });
    await audit(auth, 'payment.create', 'booking', found.id, null, { paymentId: id, amount: b.amount, mode: b.mode });
    res.status(201).json({ data: { id } });
  }),
);

/** Correcting a wrong entry is for managers; the row is kept, only marked removed. */
salesRouter.delete(
  '/bookings/:id/payments/:paymentId',
  requirePerm('leads:reopen'),
  asyncHandler(async (req, res) => {
    const auth = getAuth(req);
    const booking = await loadBooking(auth, req.params.id, 'leads:reopen');
    const payment = await db('booking_payments').where({ id: req.params.paymentId, booking_id: booking.id }).whereNull('deleted_at').first();
    if (!payment) throw notFound('Payment');
    await db('booking_payments').where({ id: payment.id }).update({ deleted_at: new Date(), deleted_by: auth.userId });
    await audit(auth, 'payment.delete', 'booking', booking.id, { paymentId: payment.id, amount: payment.amount }, null);
    res.json({ data: { ok: true } });
  }),
);

/** Cancelling is for managers (same right as reopening a closed lead). */
salesRouter.post(
  '/bookings/:id/cancel',
  requirePerm('leads:reopen'),
  asyncHandler(async (req, res) => {
    const auth = getAuth(req);
    const { reason } = parse(z.object({ reason: z.string().trim().min(1, 'Enter a reason').max(500) }), req.body);
    const booking = await db('bookings').where({ id: req.params.id }).first();
    if (!booking) throw notFound('Booking');
    await getEntityScoped(auth, 'lead', booking.lead_id, 'leads:reopen');
    if (booking.status !== 'booked') throw unprocessable('This booking is already cancelled', null, 'CANCELLED');
    await db.transaction(async (trx) => {
      await trx('bookings').where({ id: booking.id }).update({ status: 'cancelled', cancel_reason: reason, cancelled_at: new Date(), updated_by: auth.userId });
      const other = await trx('bookings').where({ lead_id: booking.lead_id, status: 'booked' }).first();
      if (!other) await reopenBookedLead(trx, booking.lead_id, auth.userId);
      await logActivity({ entityType: 'lead', entityId: booking.lead_id, actorId: auth.userId, type: 'booking_cancelled', summary: `Booking of unit ${booking.unit_no} cancelled: ${reason}` }, trx);
    });
    await audit(auth, 'booking.cancel', 'booking', booking.id, { status: 'booked' }, { reason });
    res.json({ data: { ok: true } });
  }),
);

// ------------------------------------------------------------------ sales overview
function period(req: Request) {
  const offset = Number(req.query.tzOffset ?? 0) || 0; // JS getTimezoneOffset()
  const today = new Date(Date.now() - offset * 60_000).toISOString().slice(0, 10);
  const from = String(req.query.from ?? `${today.slice(0, 8)}01`);
  const to = String(req.query.to ?? today);
  parse(z.object({ from: dateOnly, to: dateOnly }), { from, to });
  const at = (d: string) => new Date(new Date(`${d}T00:00:00Z`).getTime() + offset * 60_000);
  const serviceId = Number(req.query.serviceId) > 0 ? Number(req.query.serviceId) : null; // optional: one product only
  return { from, to, today, serviceId, start: at(from), end: new Date(at(to).getTime() + 86_400_000), todayStart: at(today), todayEnd: new Date(at(today).getTime() + 86_400_000) };
}

const num = (v: unknown) => Number(v ?? 0);

/** Money received between two dates (one row per payment) - used by the voice assistant and handy for reports. */
salesRouter.get(
  '/payments',
  requirePerm('leads:view'),
  asyncHandler(async (req, res) => {
    const auth = getAuth(req);
    const { from, to, serviceId } = period(req);
    const qb = db('booking_payments as p')
      .join('bookings as b', 'b.id', 'p.booking_id')
      .join('leads as l', 'l.id', 'b.lead_id')
      .join('contacts as c', 'c.id', 'b.contact_id')
      .leftJoin('services as s', 's.id', 'b.service_id')
      .whereNull('p.deleted_at').whereNull('l.deleted_at').where('b.status', 'booked')
      .where('p.paid_on', '>=', from).where('p.paid_on', '<=', to)
      .orderBy('p.paid_on', 'desc').orderBy('p.id', 'desc').limit(200)
      .select('p.id', 'p.amount', 'p.paid_on', 'p.mode', 'b.id as booking_id', 'b.lead_id', 'b.unit_no', 's.name as product_name', 'c.first_name', 'c.last_name');
    applyScope(qb, await scopeUserIds(auth, 'leads:view'), 'l.owner_id');
    if (serviceId) qb.where('b.service_id', serviceId);
    const rows = await qb;
    res.json({ data: rows.map((r: any) => hideMoney(auth, { ...r, amount: Number(r.amount) })) });
  }),
);

/** Leads the caller may see (duplicates are not counted), optionally for one product. */
const scopedLeads = (ids: number[] | null, serviceId: number | null = null) => {
  const qb = db('leads as l').whereNull('l.deleted_at').whereNot('l.status', 'Duplicate');
  applyScope(qb, ids, 'l.owner_id');
  if (serviceId) qb.where('l.service_id', serviceId);
  return qb;
};
/** Follow-ups on leads the caller may see, optionally for one product. */
const scopedFollowUps = (ids: number[] | null, serviceId: number | null = null) => {
  const qb = db('follow_ups as f').join('leads as l', function () { this.on('l.id', 'f.entity_id').andOn('f.entity_type', db.raw('?', ['lead'])); })
    .whereNull('f.deleted_at').whereNull('l.deleted_at');
  applyScope(qb, ids, 'f.assigned_to');
  if (serviceId) qb.where('l.service_id', serviceId);
  return qb;
};

salesRouter.get(
  '/sales/summary',
  requirePerm('leads:view'),
  asyncHandler(async (req, res) => {
    const auth = getAuth(req);
    const ids = await scopeUserIds(auth, 'leads:view');
    const { from, to, today, serviceId, start, end, todayStart, todayEnd } = period(req);

    const leads = () => scopedLeads(ids, serviceId);
    const followUps = () => scopedFollowUps(ids, serviceId);
    const visitsDone = () => followUps().where('f.type', 'site_visit').where('f.status', 'done').where('f.completed_at', '>=', start).where('f.completed_at', '<', end);
    const booked = () => {
      const qb = bookingQuery().where('b.status', 'booked').where('b.booking_date', '>=', from).where('b.booking_date', '<=', to);
      applyScope(qb, ids, 'l.owner_id');
      if (serviceId) qb.where('b.service_id', serviceId);
      return qb;
    };
    const calls = () => {
      const qb = db('communications as m').whereNull('m.deleted_at').where('m.channel', 'call').where('m.occurred_at', '>=', start).where('m.occurred_at', '<', end);
      applyScope(qb, ids, 'm.user_id');
      return qb;
    };

    const [upcoming, overdue, leadRows, visitRows, bookingRows, people, peopleLeads, peopleVisits, peopleCalls, peopleBookings, products, leadsTodayRows, doneList, todayVisits] = await Promise.all([
      followUps().join('contacts as c', 'c.id', 'l.contact_id').leftJoin('services as s', 's.id', 'l.service_id').join('users as u', 'u.id', 'f.assigned_to')
        .where('f.type', 'site_visit').where('f.status', 'pending').orderBy('f.due_at').limit(30)
        .select('f.id', 'f.due_at', 'f.type', 'f.notes', 'f.entity_id as lead_id', 'c.first_name', 'c.last_name', 'c.phone_e164', 's.name as product_name', 'u.name as assigned_to_name'),
      followUps().where('f.status', 'pending').where('f.due_at', '<', new Date()).count({ n: '*' }).first(),
      leads().where('l.created_at', '>=', start).where('l.created_at', '<', end).groupBy('l.service_id').select('l.service_id').count({ n: '*' }),
      visitsDone().groupBy('l.service_id').select('l.service_id').count({ n: '*' }),
      booked().groupBy('b.service_id').select('b.service_id').count({ n: '*' }).sum({ value: 'b.total_price' }),
      db('users').whereNull('deleted_at').select('id', 'name'),
      leads().where('l.created_at', '>=', start).where('l.created_at', '<', end).whereNotNull('l.owner_id').groupBy('l.owner_id').select('l.owner_id as user_id').count({ n: '*' }),
      visitsDone().groupBy('f.assigned_to').select('f.assigned_to as user_id').count({ n: '*' }),
      calls().groupBy('m.user_id').select('m.user_id').count({ n: '*' }),
      booked().groupBy('b.sold_by').select('b.sold_by as user_id').count({ n: '*' }).sum({ value: 'b.total_price' }),
      db('services').whereNull('deleted_at').orderBy('name').select('id', 'name'),
      leads().where('l.created_at', '>=', todayStart).where('l.created_at', '<', todayEnd).groupBy('l.service_id').select('l.service_id').count({ n: '*' }),
      visitsDone().join('contacts as c', 'c.id', 'l.contact_id').leftJoin('services as s', 's.id', 'l.service_id').join('users as u', 'u.id', 'f.assigned_to')
        .orderBy('f.completed_at', 'desc').limit(100)
        .select('f.id', 'f.completed_at', 'f.notes', 'f.entity_id as lead_id', 'c.first_name', 'c.last_name', 'c.phone_e164', 's.name as product_name', 'u.name as assigned_to_name'),
      // only today's visits (older pending ones are overdue, not "today")
      followUps().join('contacts as c', 'c.id', 'l.contact_id').leftJoin('services as s', 's.id', 'l.service_id').join('users as u', 'u.id', 'f.assigned_to')
        .where('f.type', 'site_visit').where('f.status', 'pending').where('f.due_at', '>=', todayStart).where('f.due_at', '<', todayEnd).orderBy('f.due_at')
        .select('f.id', 'f.due_at', 'f.type', 'f.notes', 'f.entity_id as lead_id', 'c.first_name', 'c.last_name', 'c.phone_e164', 's.name as product_name', 'u.name as assigned_to_name'),
    ]);

    // money actually received in the period, and what is still to be collected on all live bookings
    const received = db('booking_payments as p').join('bookings as b', 'b.id', 'p.booking_id').join('leads as l', 'l.id', 'b.lead_id')
      .whereNull('p.deleted_at').whereNull('l.deleted_at').where('b.status', 'booked').where('p.paid_on', '>=', from).where('p.paid_on', '<=', to).sum({ n: 'p.amount' }).first();
    applyScope(received, ids, 'l.owner_id');
    if (serviceId) received.where('b.service_id', serviceId);
    const open = bookingQuery().where('b.status', 'booked').select('b.total_price', paidColumn());
    applyScope(open, ids, 'l.owner_id');
    if (serviceId) open.where('b.service_id', serviceId);
    // bookings day by day in the period; "today" is counted even when another period is chosen
    const day = db.raw("DATE_FORMAT(b.booking_date, '%Y-%m-%d')");
    const byDayQuery = booked().groupByRaw("DATE_FORMAT(b.booking_date, '%Y-%m-%d')").orderBy('day', 'desc')
      .select({ day }).count({ n: '*' }).sum({ value: 'b.total_price' });
    const todayQuery = bookingQuery().where('b.status', 'booked').where('b.booking_date', today).count({ n: '*' }).sum({ value: 'b.total_price' }).first();
    applyScope(todayQuery, ids, 'l.owner_id');
    if (serviceId) todayQuery.where('b.service_id', serviceId);
    const [receivedRow, openRows, dayRows, todayRow] = await Promise.all([received, open, byDayQuery, todayQuery]);
    const pending = (openRows as any[]).reduce((a, r) => a + Number(r.total_price) - Number(r.paid ?? 0), 0);
    const fullyPaid = (openRows as any[]).filter((r) => Number(r.paid ?? 0) >= Number(r.total_price)).length;

    const find = (rows: any[], key: string, id: number | null) => rows.find((r) => r[key] === id);
    const byProduct = [...products, { id: null, name: 'No product' }].map((p: any) => ({
      id: p.id, name: p.name,
      enquiries_today: num(find(leadsTodayRows as any[], 'service_id', p.id)?.n),
      enquiries: num(find(leadRows as any[], 'service_id', p.id)?.n),
      site_visits: num(find(visitRows as any[], 'service_id', p.id)?.n),
      bookings: num(find(bookingRows as any[], 'service_id', p.id)?.n),
      value: num(find(bookingRows as any[], 'service_id', p.id)?.value),
    })).filter((r) => (serviceId ? r.id === serviceId : r.id !== null || r.enquiries || r.site_visits || r.bookings));
    const byPerson = (people as any[]).map((u) => ({
      id: u.id, name: u.name,
      leads: num(find(peopleLeads as any[], 'user_id', u.id)?.n),
      calls: num(find(peopleCalls as any[], 'user_id', u.id)?.n),
      site_visits: num(find(peopleVisits as any[], 'user_id', u.id)?.n),
      bookings: num(find(peopleBookings as any[], 'user_id', u.id)?.n),
      value: num(find(peopleBookings as any[], 'user_id', u.id)?.value),
    })).filter((r) => r.leads || r.calls || r.site_visits || r.bookings);

    const total = (k: 'bookings' | 'value' | 'enquiries' | 'site_visits') => byProduct.reduce((a, r) => a + r[k], 0);
    res.json({
      data: {
        from, to, today,
        cards: {
          enquiries: total('enquiries'),
          site_visits_today: (todayVisits as any[]).length,
          site_visits_done: total('site_visits'),
          overdue_follow_ups: num((overdue as any)?.n),
          bookings: total('bookings'),
          bookings_today: num((todayRow as any)?.n),
          ...(has(auth, 'deals:value') ? { value: total('value'), value_today: num((todayRow as any)?.value), received: num((receivedRow as any)?.n), pending, fully_paid: fullyPaid, part_paid: (openRows as any[]).length - fullyPaid } : {}),
        },
        by_day: (dayRows as any[]).map((r) => hideMoney(auth, { day: r.day, bookings: num(r.n), value: num(r.value) })),
        upcoming_visits: upcoming,
        done_visits: doneList,
        today_visits: todayVisits,
        by_product: byProduct.map((r) => hideMoney(auth, r)),
        by_person: byPerson.map((r) => hideMoney(auth, r)),
      },
    });
  }),
);

// ------------------------------------------------------------------ dashboard
/** What the Dashboard shows on top of /sales/summary: today's work, lead status, last 14 days, latest enquiries, things needing attention. */
salesRouter.get(
  '/dashboard/overview',
  requirePerm('dashboard:view'),
  asyncHandler(async (req, res) => {
    const auth = getAuth(req);
    const ids = await scopeUserIds(auth, 'leads:view');
    const offset = Number(req.query.tzOffset ?? 0) || 0;
    const { start, end, todayStart, todayEnd, serviceId } = period(req);
    const since = new Date(todayStart.getTime() - 13 * 86_400_000);
    const closed = ['Lost', 'Converted', 'Unqualified', 'Duplicate'];

    const mayAssign = has(auth, 'leads:assign');
    const mayEmail = has(auth, 'emails:send') || has(auth, 'templates:manage') || has(auth, 'settings:manage');
    const sees = has(auth, 'settings:manage') || has(auth, 'templates:manage');

    const emails = () => {
      const qb = db('email_logs as e').where('e.created_at', '>=', start).where('e.created_at', '<', end);
      if (!sees) applyScope(qb, ids, 'e.sent_by');
      return qb;
    };

    const leadList = () => scopedLeads(ids, serviceId).join('contacts as c', 'c.id', 'l.contact_id').leftJoin('services as s', 's.id', 'l.service_id').leftJoin('lead_sources as src', 'src.id', 'l.source_id')
      .select('l.id', 'l.status', 'l.created_at', 'c.first_name', 'c.last_name', 'c.phone_e164', 's.name as product_name', 'src.name as source_name');

    const [newToday, statusRows, recent, dueToday, todo, latest, todayList, unassigned, emailRows, failedEnquiries] = await Promise.all([
      scopedLeads(ids, serviceId).where('l.created_at', '>=', todayStart).where('l.created_at', '<', todayEnd).count({ n: '*' }).first(),
      scopedLeads(ids, serviceId).groupBy('l.status').select('l.status').count({ n: '*' }),
      scopedLeads(ids, serviceId).where('l.created_at', '>=', since).where('l.created_at', '<', todayEnd).select('l.created_at').limit(20_000),
      scopedFollowUps(ids, serviceId).where('f.status', 'pending').where('f.due_at', '>=', todayStart).where('f.due_at', '<', todayEnd).count({ n: '*' }).first(),
      scopedFollowUps(ids, serviceId).join('contacts as c', 'c.id', 'l.contact_id').leftJoin('services as s', 's.id', 'l.service_id').join('users as u', 'u.id', 'f.assigned_to')
        .where('f.status', 'pending').where('f.due_at', '<', todayEnd).orderBy('f.due_at').limit(10)
        .select('f.id', 'f.due_at', 'f.type', 'f.notes', 'f.entity_id as lead_id', 'c.first_name', 'c.last_name', 'c.phone_e164', 's.name as product_name', 'u.name as assigned_to_name'),
      leadList().orderBy('l.id', 'desc').limit(8),
      leadList().where('l.created_at', '>=', todayStart).where('l.created_at', '<', todayEnd).orderBy('l.id', 'desc').limit(100),
      mayAssign ? db('leads as l').whereNull('l.deleted_at').whereNull('l.owner_id').whereNotIn('l.status', closed).modify((qb) => { if (serviceId) qb.where('l.service_id', serviceId); }).count({ n: '*' }).first() : Promise.resolve({ n: 0 }),
      mayEmail ? emails().groupBy('e.status').select('e.status').count({ n: '*' }) : Promise.resolve([]),
      has(auth, 'enquiries:manage') ? db('enquiries').where({ status: 'failed' }).count({ n: '*' }).first() : Promise.resolve({ n: 0 }),
    ]);

    // enquiries per day for the last 14 days, in the caller's own day boundaries
    const dayOf = (d: Date) => new Date(d.getTime() - offset * 60_000).toISOString().slice(0, 10);
    const counts = new Map<string, number>();
    for (const r of recent as any[]) {
      const day = dayOf(new Date(r.created_at));
      counts.set(day, (counts.get(day) ?? 0) + 1);
    }
    const perDay = Array.from({ length: 14 }, (_, i) => {
      const day = dayOf(new Date(since.getTime() + i * 86_400_000));
      return { day, count: counts.get(day) ?? 0 };
    });

    const mail = Object.fromEntries((emailRows as any[]).map((r) => [r.status, num(r.n)]));
    res.json({
      data: {
        new_today: num((newToday as any)?.n),
        follow_ups_due_today: num((dueToday as any)?.n),
        unassigned: mayAssign ? num((unassigned as any)?.n) : null,
        failed_enquiries: has(auth, 'enquiries:manage') ? num((failedEnquiries as any)?.n) : null,
        lead_status: (statusRows as any[]).map((r) => ({ status: r.status, count: num(r.n) })),
        per_day: perDay,
        follow_ups: todo,
        latest_leads: latest,
        today_leads: todayList,
        emails: mayEmail ? { sent: num(mail.sent), test_mode: num(mail.logged), queued: num(mail.queued), failed: num(mail.failed) } : null,
      },
    });
  }),
);
