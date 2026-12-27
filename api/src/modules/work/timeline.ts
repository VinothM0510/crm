import { db } from '../../db/knex';
import { EntityType } from '../../core/activity';
import { PageParams } from '../../core/context';
import { qList } from '../../core/context';

/**
 * One timeline for every record type. A contact's timeline also shows the activity of its leads and
 * deals; a company's shows its contacts' activity - so the full customer story is in one place.
 */
export async function getTimeline(entityType: EntityType, entityId: number, p: PageParams, types: string[] = []) {
  const qb = db('activities as a').leftJoin('users as u', 'u.id', 'a.actor_id');
  qb.where(function () {
    this.where({ 'a.entity_type': entityType, 'a.entity_id': entityId });
    if (entityType === 'contact') {
      this.orWhere(function () {
        this.where('a.entity_type', 'lead').whereIn('a.entity_id', db('leads').select('id').where({ contact_id: entityId }));
      }).orWhere(function () {
        this.where('a.entity_type', 'deal').whereIn('a.entity_id', db('deals').select('id').where({ contact_id: entityId }));
      });
    } else if (entityType === 'company') {
      this.orWhere(function () {
        this.where('a.entity_type', 'contact').whereIn('a.entity_id', db('contacts').select('id').where({ company_id: entityId }));
      }).orWhere(function () {
        this.where('a.entity_type', 'deal').whereIn('a.entity_id', db('deals').select('id').where({ company_id: entityId }));
      });
    } else if (entityType === 'deal') {
      // include the originating lead's history so the deal carries the whole story
      this.orWhere(function () {
        this.where('a.entity_type', 'lead').whereIn('a.entity_id', db('deals').select('lead_id').where({ id: entityId }).whereNotNull('lead_id'));
      });
    }
  });
  if (types.length) qb.whereIn('a.type', types);
  const countRow: any = await qb.clone().count({ c: '*' }).first();
  const rows = await qb
    .clone()
    .select('a.id', 'a.entity_type', 'a.entity_id', 'a.actor_id', 'u.name as actor_name', 'a.type', 'a.summary', 'a.metadata', 'a.occurred_at')
    .orderBy('a.occurred_at', 'desc')
    .orderBy('a.id', 'desc')
    .limit(p.limit)
    .offset(p.offset);
  return { data: rows, meta: { page: p.page, limit: p.limit, total: Number(countRow?.c ?? 0) } };
}

export const typesFilter = (v: unknown) => qList(v);
