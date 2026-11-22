import { parseSesEvent, rollUpEvents, normalizeAddress } from './ses-event';

const mail = {
  timestamp: '2026-11-17T10:00:00.000Z',
  messageId: 'ses-1',
  source: 'Collabute <team@collabute.ai>',
  destination: ['Ada <Ada@Example.com>'],
};
const parse = (payload: object) => parseSesEvent(JSON.stringify(payload));

describe('parseSesEvent', () => {
  it('parses a send event at the mail timestamp', () => {
    const event = parse({ eventType: 'Send', mail, send: {} });
    expect(event).toMatchObject({
      type: 'send',
      sesMessageId: 'ses-1',
      recipients: ['ada@example.com'],
      occurredAt: new Date('2026-11-17T10:00:00.000Z'),
    });
    expect(event?.dedupeKey).toMatch(/^[0-9a-f]{64}$/);
  });

  it('parses delivery, bounce, complaint and delay details', () => {
    expect(
      parse({ eventType: 'Delivery', mail, delivery: { timestamp: '2026-11-17T10:00:02.000Z', recipients: ['ada@example.com'], smtpResponse: '250 OK', processingTimeMillis: 900 } }),
    ).toMatchObject({ type: 'delivery', occurredAt: new Date('2026-11-17T10:00:02.000Z'), details: { smtpResponse: '250 OK', processingTimeMillis: 900 } });

    expect(
      parse({ eventType: 'Bounce', mail, bounce: { timestamp: '2026-11-17T10:00:03.000Z', bounceType: 'Permanent', bounceSubType: 'General', bouncedRecipients: [{ emailAddress: 'Ada@Example.com', diagnosticCode: 'smtp; 550' }] } }),
    ).toMatchObject({ type: 'bounce', recipients: ['ada@example.com'], details: { bounceType: 'Permanent', bounceSubType: 'General' } });

    expect(
      parse({ eventType: 'Complaint', mail, complaint: { timestamp: '2026-11-17T11:00:00.000Z', complainedRecipients: [{ emailAddress: 'ada@example.com' }], complaintFeedbackType: 'abuse', userAgent: 'Yahoo' } }),
    ).toMatchObject({ type: 'complaint', userAgent: 'Yahoo', details: { complaintFeedbackType: 'abuse' } });

    expect(
      parse({ eventType: 'DeliveryDelay', mail, deliveryDelay: { timestamp: '2026-11-17T10:30:00.000Z', delayType: 'MailboxFull', delayedRecipients: [{ emailAddress: 'ada@example.com' }] } }),
    ).toMatchObject({ type: 'delivery_delay', details: { delayType: 'MailboxFull' } });
  });

  it('reads the campaign of a tagged send and leaves untagged sends alone', () => {
    const tagged = parse({
      eventType: 'Send',
      mail: {
        ...mail,
        tags: { campaign: ['ios-testflight-2026-11'], template: ['ios-testflight'], 'ses:configuration-set': ['collabute-prod'] },
        commonHeaders: { from: ['Collabute <team@collabute.ai>'], subject: 'Collabute is on iPhone' },
      },
      send: {},
    });
    expect(tagged?.campaign).toEqual({
      template: 'ios-testflight',
      subject: 'Collabute is on iPhone',
      from: 'Collabute <team@collabute.ai>',
      tags: { campaign: 'ios-testflight-2026-11', template: 'ios-testflight' },
    });
    expect(parse({ eventType: 'Send', mail, send: {} })?.campaign).toBeUndefined();
  });

  it('keeps the link, IP and user agent of opens and clicks', () => {
    expect(
      parse({ eventType: 'Open', mail, open: { timestamp: '2026-11-17T10:05:00.000Z', ipAddress: '1.2.3.4', userAgent: 'Mail' } }),
    ).toMatchObject({ type: 'open', ipAddress: '1.2.3.4', userAgent: 'Mail', link: null });
    expect(
      parse({ eventType: 'Click', mail, click: { timestamp: '2026-11-17T10:06:00.000Z', ipAddress: '1.2.3.4', userAgent: 'Mail', link: 'https://collabute.ai/a', linkTags: { cta: ['open'] } } }),
    ).toMatchObject({ type: 'click', link: 'https://collabute.ai/a', details: { linkTags: { cta: ['open'] } } });
  });

  it('parses rejects and rendering failures', () => {
    expect(parse({ eventType: 'Reject', mail, reject: { reason: 'Bad content' } })).toMatchObject({ type: 'reject', details: { reason: 'Bad content' } });
    expect(parse({ eventType: 'Rendering Failure', mail, failure: { errorMessage: 'x', templateName: 't' } })).toMatchObject({ type: 'rendering_failure', details: { errorMessage: 'x' } });
  });

  it('accepts the notificationType key of SES identity notifications', () => {
    expect(parse({ notificationType: 'Delivery', mail, delivery: { timestamp: '2026-11-17T10:00:02.000Z', recipients: [] } })?.type).toBe('delivery');
  });

  it('gives the same payload the same dedupe key and a different payload another', () => {
    const open = { eventType: 'Open', mail, open: { timestamp: '2026-11-17T10:05:00.000Z' } };
    const second = { eventType: 'Open', mail, open: { timestamp: '2026-11-17T10:05:01.000Z' } };
    expect(parse(open)?.dedupeKey).toBe(parse(open)?.dedupeKey);
    expect(parse(open)?.dedupeKey).not.toBe(parse(second)?.dedupeKey);
  });

  it('returns null for anything that is not an SES email event', () => {
    expect(parseSesEvent('nope')).toBeNull();
    expect(parse({ eventType: 'Subscription', mail })).toBeNull();
    expect(parse({ eventType: 'Send', mail: { timestamp: mail.timestamp } })).toBeNull();
    expect(parse({ eventType: 'Send', mail: { messageId: 'ses-1' } })).toBeNull();
  });
});

describe('normalizeAddress', () => {
  it('strips display names and lower-cases', () => {
    expect(normalizeAddress('"Ada L" <Ada@Example.com>')).toBe('ada@example.com');
    expect(normalizeAddress(' Bob@Example.com ')).toBe('bob@example.com');
  });
});

describe('rollUpEvents', () => {
  const at = (minute: number) => new Date(Date.UTC(2026, 10, 17, 10, minute));

  it('starts as sent with nothing counted', () => {
    expect(rollUpEvents([])).toMatchObject({ status: 'sent', openCount: 0, clickCount: 0, lastEventAt: null });
  });

  it('counts opens and clicks and keeps first and last times', () => {
    const rollup = rollUpEvents([
      { type: 'send', occurredAt: at(0) },
      { type: 'delivery', occurredAt: at(1) },
      { type: 'open', occurredAt: at(9) },
      { type: 'open', occurredAt: at(5) },
      { type: 'click', occurredAt: at(6) },
    ]);
    expect(rollup).toMatchObject({
      status: 'clicked',
      deliveredAt: at(1),
      firstOpenedAt: at(5),
      lastOpenedAt: at(9),
      openCount: 2,
      firstClickedAt: at(6),
      clickCount: 1,
      lastEventAt: at(9),
    });
  });

  it('takes the most significant status regardless of arrival order', () => {
    expect(rollUpEvents([{ type: 'open', occurredAt: at(5) }, { type: 'delivery', occurredAt: at(1) }]).status).toBe('opened');
    expect(rollUpEvents([{ type: 'delivery_delay', occurredAt: at(1) }, { type: 'delivery', occurredAt: at(2) }]).status).toBe('delivered');
    expect(rollUpEvents([{ type: 'complaint', occurredAt: at(9) }, { type: 'click', occurredAt: at(10) }]).status).toBe('complained');
  });

  it('flags bounces with their type, complaints and rejects', () => {
    const bounce = rollUpEvents([
      { type: 'send', occurredAt: at(0) },
      { type: 'bounce', occurredAt: at(1), details: { bounceType: 'Permanent' } },
    ]);
    expect(bounce).toMatchObject({ status: 'bounced', bouncedAt: at(1), bounceType: 'Permanent' });
    expect(rollUpEvents([{ type: 'complaint', occurredAt: at(3) }]).complainedAt).toEqual(at(3));
    expect(rollUpEvents([{ type: 'reject', occurredAt: at(0) }])).toMatchObject({ status: 'rejected', rejectedAt: at(0) });
    expect(rollUpEvents([{ type: 'rendering_failure', occurredAt: at(0) }]).status).toBe('failed');
  });

  it('ignores unknown event types', () => {
    expect(rollUpEvents([{ type: 'subscription', occurredAt: at(0) }])).toMatchObject({ status: 'sent', lastEventAt: null });
  });
});
