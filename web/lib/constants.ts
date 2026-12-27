export const LEAD_STATUSES = [
  'New', 'Assigned', 'Attempted Contact', 'Contacted', 'Qualifying', 'Qualified', 'Nurturing', 'Unqualified', 'Duplicate', 'Converted', 'Lost',
] as const;

export const OPEN_BOARD_STATUSES = ['New', 'Assigned', 'Attempted Contact', 'Contacted', 'Qualifying', 'Qualified', 'Nurturing'];

export const NEEDS_FOLLOW_UP = ['Contacted', 'Qualifying', 'Nurturing'];

export const PRIORITIES = ['low', 'medium', 'high', 'urgent'] as const;

export const CHANNELS = ['call', 'site_visit', 'email', 'meeting', 'whatsapp'] as const;

type Tone = 'neutral' | 'info' | 'ok' | 'warn' | 'danger' | 'accent';

export const STATUS_TONE: Record<string, Tone> = {
  New: 'info', Assigned: 'info', 'Attempted Contact': 'warn', Contacted: 'accent', Qualifying: 'accent', Qualified: 'ok',
  Nurturing: 'warn', Unqualified: 'neutral', Duplicate: 'neutral', Converted: 'ok', Lost: 'danger',
};

export const PRIORITY_TONE: Record<string, Tone> = { low: 'neutral', medium: 'info', high: 'warn', urgent: 'danger' };

export const SOURCE_FIELDS = [
  ['name', 'Full name'], ['firstName', 'First name'], ['lastName', 'Last name'], ['email', 'Email'], ['phone', 'Phone'], ['company', 'Company'],
  ['designation', 'Job title'], ['title', 'Lead title'], ['message', 'Message / notes'], ['service', 'Service'], ['budgetRange', 'Budget'],
  ['city', 'City'], ['country', 'Country'],
] as const;
