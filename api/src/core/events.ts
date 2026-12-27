import { EventEmitter } from 'events';
import { log } from './logger';

/**
 * In-process event bus. Modules publish domain events; subscribers (email, notifications, automation)
 * react. Handlers never throw into the publisher - failures are logged, and anything that must not be lost
 * (acknowledgement emails etc.) is turned into a durable background job by the subscriber.
 */
export interface DomainEvents {
  'enquiry.received': { enquiryId: number };
  'lead.created': { leadId: number; actorId: number | null; viaEnquiryId?: number | null };
  'lead.assigned': { leadId: number; ownerId: number; previousOwnerId: number | null; actorId: number | null };
  'lead.unassigned': { leadId: number };
  'lead.status_changed': { leadId: number; from: string; to: string; actorId: number | null };
  'lead.converted': { leadId: number; dealId: number; actorId: number | null };
  'lead.returning_visitor': { leadId: number; enquiryId: number };
  'lead.sla_breached': { leadId: number };
  'deal.stage_changed': { dealId: number; fromStageId: number | null; toStageId: number; actorId: number | null };
  'deal.won': { dealId: number; actorId: number | null };
  'deal.lost': { dealId: number; actorId: number | null };
  'followup.due': { followUpId: number };
  'task.due': { taskId: number };
}

type Handler<K extends keyof DomainEvents> = (payload: DomainEvents[K]) => Promise<void> | void;

class Bus {
  private ee = new EventEmitter();
  constructor() {
    this.ee.setMaxListeners(50);
  }
  on<K extends keyof DomainEvents>(event: K, handler: Handler<K>) {
    this.ee.on(event, async (payload: DomainEvents[K]) => {
      try {
        await handler(payload);
      } catch (err: any) {
        log.error(`event handler failed: ${event}`, { error: err?.message, payload });
      }
    });
  }
  emit<K extends keyof DomainEvents>(event: K, payload: DomainEvents[K]) {
    this.ee.emit(event, payload);
  }
}

export const bus = new Bus();
