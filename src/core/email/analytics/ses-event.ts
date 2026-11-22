import { createHash } from 'node:crypto';

export const EMAIL_EVENT_TYPES = [
  'send',
  'delivery',
  'delivery_delay',
  'open',
  'click',
  'bounce',
  'complaint',
  'reject',
  'rendering_failure',
] as const;
export type EmailEventType = (typeof EMAIL_EVENT_TYPES)[number];

export const EMAIL_STATUSES = [
  'sent',
  'delivery_delayed',
  'delivered',
  'opened',
  'clicked',
  'failed',
  'rejected',
  'bounced',
  'complained',
] as const;
export type EmailStatus = (typeof EMAIL_STATUSES)[number];

const SES_EVENT_TYPES: Record<string, EmailEventType> = {
  Send: 'send',
  Delivery: 'delivery',
  DeliveryDelay: 'delivery_delay',
  Open: 'open',
  Click: 'click',
  Bounce: 'bounce',
  Complaint: 'complaint',
  Reject: 'reject',
  'Rendering Failure': 'rendering_failure',
};

/** The status an event moves a message to. */
const EVENT_STATUS: Record<EmailEventType, EmailStatus> = {
  send: 'sent',
  delivery_delay: 'delivery_delayed',
  delivery: 'delivered',
  open: 'opened',
  click: 'clicked',
  rendering_failure: 'failed',
  reject: 'rejected',
  bounce: 'bounced',
  complaint: 'complained',
};

/** What the webhook needs to record a campaign email that no gateway mailer recorded. */
export interface CampaignSend {
  template: string;
  subject: string;
  from: string;
  tags: Record<string, string>;
}

export interface NormalizedSesEvent {
  type: EmailEventType;
  sesMessageId: string;
  occurredAt: Date;
  recipients: string[];
  link: string | null;
  ipAddress: string | null;
  userAgent: string | null;
  details: Record<string, unknown>;
  /** sha256 of the SES payload: an SNS redelivery of the same event has the same key. */
  dedupeKey: string;
  /** Set on a Send event that carries a `campaign` tag. */
  campaign?: CampaignSend;
}

type Json = Record<string, unknown>;

const asRecord = (value: unknown): Json =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Json) : {};
const asString = (value: unknown): string | null =>
  typeof value === 'string' && value.length > 0 ? value : null;

function addresses(list: unknown, key?: string): string[] {
  if (!Array.isArray(list)) return [];
  return list
    .map((entry) => (key ? asString(asRecord(entry)[key]) : asString(entry)))
    .filter((entry): entry is string => entry !== null)
    .map(normalizeAddress);
}

/** `"Name" <a@b.com>` -> `a@b.com`, lower-cased. */
export function normalizeAddress(value: string): string {
  const match = /<([^>]+)>\s*$/.exec(value);
  return (match ? match[1] : value).trim().toLowerCase();
}

function parseDate(value: unknown): Date | null {
  const text = asString(value);
  if (!text) return null;
  const date = new Date(text);
  return Number.isNaN(date.getTime()) ? null : date;
}

function pick(source: Json, keys: string[]): Json {
  return Object.fromEntries(keys.filter((key) => source[key] !== undefined).map((key) => [key, source[key]]));
}

/** Custom SES message tags (`{ name: [value] }`), without the `ses:` ones SES adds itself. */
function customTags(value: unknown): Record<string, string> {
  return Object.fromEntries(
    Object.entries(asRecord(value))
      .filter(([name]) => !name.startsWith('ses:'))
      .map(([name, values]) => [name, Array.isArray(values) ? asString(values[0]) : asString(values)])
      .filter((entry): entry is [string, string] => entry[1] !== null),
  );
}

function campaignSend(mail: Json): CampaignSend | null {
  const tags = customTags(mail.tags);
  if (!tags.campaign) return null;
  const headers = asRecord(mail.commonHeaders);
  const from = Array.isArray(headers.from) ? asString(headers.from[0]) : null;
  return {
    template: tags.template ?? tags.campaign,
    subject: asString(headers.subject) ?? '',
    from: from ?? asString(mail.source) ?? '',
    tags,
  };
}

/**
 * Turns an SES event-publishing payload (the SNS `Message`) into one row.
 * Returns null for payloads that are not SES email events.
 */
export function parseSesEvent(raw: string): NormalizedSesEvent | null {
  let payload: Json;
  try {
    payload = asRecord(JSON.parse(raw));
  } catch {
    return null;
  }
  const typeName = asString(payload.eventType) ?? asString(payload.notificationType);
  const type = typeName ? SES_EVENT_TYPES[typeName] : undefined;
  const mail = asRecord(payload.mail);
  const sesMessageId = asString(mail.messageId);
  if (!type || !sesMessageId) return null;

  const destination = addresses(mail.destination);
  const base = {
    type,
    sesMessageId,
    recipients: destination,
    link: null as string | null,
    ipAddress: null as string | null,
    userAgent: null as string | null,
    details: {} as Json,
    dedupeKey: createHash('sha256').update(raw).digest('hex'),
  };
  let section: Json = {};
  let campaign: CampaignSend | null = null;

  switch (type) {
    case 'delivery': {
      section = asRecord(payload.delivery);
      base.recipients = addresses(section.recipients);
      base.details = pick(section, ['smtpResponse', 'processingTimeMillis', 'reportingMTA']);
      break;
    }
    case 'delivery_delay': {
      section = asRecord(payload.deliveryDelay);
      base.recipients = addresses(section.delayedRecipients, 'emailAddress');
      base.details = pick(section, ['delayType', 'expirationTime', 'delayedRecipients']);
      break;
    }
    case 'bounce': {
      section = asRecord(payload.bounce);
      base.recipients = addresses(section.bouncedRecipients, 'emailAddress');
      base.details = pick(section, ['bounceType', 'bounceSubType', 'bouncedRecipients', 'feedbackId']);
      break;
    }
    case 'complaint': {
      section = asRecord(payload.complaint);
      base.recipients = addresses(section.complainedRecipients, 'emailAddress');
      base.userAgent = asString(section.userAgent);
      base.details = pick(section, ['complaintFeedbackType', 'complaintSubType', 'complainedRecipients', 'feedbackId']);
      break;
    }
    case 'open': {
      section = asRecord(payload.open);
      base.ipAddress = asString(section.ipAddress);
      base.userAgent = asString(section.userAgent);
      break;
    }
    case 'click': {
      section = asRecord(payload.click);
      base.ipAddress = asString(section.ipAddress);
      base.userAgent = asString(section.userAgent);
      base.link = asString(section.link);
      base.details = pick(section, ['linkTags']);
      break;
    }
    case 'reject': {
      base.details = pick(asRecord(payload.reject), ['reason']);
      break;
    }
    case 'rendering_failure': {
      base.details = pick(asRecord(payload.failure), ['errorMessage', 'templateName']);
      break;
    }
    case 'send': {
      campaign = campaignSend(mail);
      if (campaign) base.details = { tags: campaign.tags };
      break;
    }
  }

  const occurredAt = parseDate(section.timestamp) ?? parseDate(mail.timestamp);
  if (!occurredAt) return null;
  return { ...base, occurredAt, ...(campaign ? { campaign } : {}) };
}

export interface RollupEvent {
  type: string;
  occurredAt: Date;
  details?: Record<string, unknown> | null;
}

export interface MessageRollup {
  status: EmailStatus;
  lastEventAt: Date | null;
  deliveredAt: Date | null;
  firstOpenedAt: Date | null;
  lastOpenedAt: Date | null;
  openCount: number;
  firstClickedAt: Date | null;
  clickCount: number;
  bouncedAt: Date | null;
  bounceType: string | null;
  complainedAt: Date | null;
  rejectedAt: Date | null;
}

const STATUS_RANK = new Map<EmailStatus, number>(EMAIL_STATUSES.map((status, index) => [status, index]));

const earliest = (current: Date | null, next: Date): Date =>
  current && current.getTime() <= next.getTime() ? current : next;
const latest = (current: Date | null, next: Date): Date =>
  current && current.getTime() >= next.getTime() ? current : next;

/**
 * Derives a message's status and counters from all of its events. Events can
 * arrive out of order, so the status is the most significant one seen (a
 * complaint outranks a bounce, which outranks a click, ...), not the last.
 */
export function rollUpEvents(events: RollupEvent[]): MessageRollup {
  const rollup: MessageRollup = {
    status: 'sent',
    lastEventAt: null,
    deliveredAt: null,
    firstOpenedAt: null,
    lastOpenedAt: null,
    openCount: 0,
    firstClickedAt: null,
    clickCount: 0,
    bouncedAt: null,
    bounceType: null,
    complainedAt: null,
    rejectedAt: null,
  };

  for (const event of events) {
    const type = event.type as EmailEventType;
    const status = EVENT_STATUS[type];
    if (!status) continue;
    const at = event.occurredAt;
    rollup.lastEventAt = latest(rollup.lastEventAt, at);
    if (STATUS_RANK.get(status)! > STATUS_RANK.get(rollup.status)!) rollup.status = status;

    switch (type) {
      case 'delivery':
        rollup.deliveredAt = earliest(rollup.deliveredAt, at);
        break;
      case 'open':
        rollup.openCount += 1;
        rollup.firstOpenedAt = earliest(rollup.firstOpenedAt, at);
        rollup.lastOpenedAt = latest(rollup.lastOpenedAt, at);
        break;
      case 'click':
        rollup.clickCount += 1;
        rollup.firstClickedAt = earliest(rollup.firstClickedAt, at);
        break;
      case 'bounce':
        rollup.bouncedAt = earliest(rollup.bouncedAt, at);
        rollup.bounceType = asString(event.details?.bounceType) ?? rollup.bounceType;
        break;
      case 'complaint':
        rollup.complainedAt = earliest(rollup.complainedAt, at);
        break;
      case 'reject':
        rollup.rejectedAt = earliest(rollup.rejectedAt, at);
        break;
      default:
        break;
    }
  }
  return rollup;
}
