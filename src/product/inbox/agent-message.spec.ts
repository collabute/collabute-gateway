import { BadRequestException } from '@nestjs/common';
import {
  FALLBACK_AGENT_LABEL,
  isAllowedAgentActionUrl,
  isReservedAgentLabel,
  normalizeAgentLabel,
  notifyUserArgsSchema,
  resolveAgentLabel,
} from './agent-message';
import { createNotificationSchema } from './inbox.types';
import { InboxController } from './inbox.controller';
import { InboxService } from './inbox.service';

describe('notifyUserArgsSchema', () => {
  it('trims the title and defaults priority to normal', () => {
    expect(notifyUserArgsSchema.parse({ title: '  Done  ' })).toEqual({
      title: 'Done',
      priority: 'normal',
    });
  });

  it('accepts a 120-character title and a 2000-character body', () => {
    const parsed = notifyUserArgsSchema.parse({
      title: 'x'.repeat(120),
      body: 'y'.repeat(2000),
      priority: 'high',
    });
    expect(parsed.title).toHaveLength(120);
    expect(parsed.body).toHaveLength(2000);
  });

  it.each([
    ['empty title', { title: '' }],
    ['blank title', { title: '   ' }],
    ['long title', { title: 'x'.repeat(121) }],
    ['long body', { title: 'Hi', body: 'x'.repeat(2001) }],
    ['unknown priority', { title: 'Hi', priority: 'urgent' }],
    ['agent identity in input', { title: 'Hi', agent: { id: 'flow', label: 'Flow' } }],
  ])('rejects %s', (_label, args) => {
    expect(notifyUserArgsSchema.safeParse(args).success).toBe(false);
  });

  it('drops a blank body', () => {
    expect(notifyUserArgsSchema.parse({ title: 'Hi', body: '   ' }).body).toBeUndefined();
  });
});

describe('isAllowedAgentActionUrl', () => {
  it.each([
    '/meetings/abc',
    '/',
    'collabute://inbox/notif_1',
    'collabute-dev://inbox/notif_1',
    'https://github.com/acme/app/pull/42',
  ])('allows %s', (url) => {
    expect(isAllowedAgentActionUrl(url)).toBe(true);
  });

  it.each([
    '',
    'meetings/abc',
    '//evil.example.com/path',
    '/\\evil.example.com',
    'http://example.com',
    'javascript:alert(1)',
    'data:text/html,hi',
    'file:///etc/passwd',
    'https://',
    'https://exa mple.com',
    `/${'x'.repeat(2048)}`,
    'https://collabute.ai@evil.example/',
    'https://user:pass@github.com/acme/app',
    'https://:secret@github.com/',
    'collabute://user@inbox/notif_1',
    'collabute-dev://user:pass@inbox/notif_1',
    'collabute-staging://inbox/notif_1',
  ])('rejects %s', (url) => {
    expect(isAllowedAgentActionUrl(url)).toBe(false);
  });
});

describe('agent labels', () => {
  it.each([
    ['zero-width space', 'Fl\u200Bow'],
    ['Cyrillic o', 'Fl\u043Ew'],
    ['reserved word in a longer label', 'Flow (Collabute)'],
    ['bidi override', '\u202Ecollabute'],
    ['Greek omicron and upper case', 'FL\u039FW'],
    ['full-width letters', '\uFF26\uFF4C\uFF4F\uFF57'],
    ['accented letter', 'Fl\u00F6w bot'],
    ['hyphenated', 'flow-bot'],
    ['Hangul choseong filler', 'Fl\u115Fow'],
    ['Hangul filler', 'Fl\u3164ow'],
    ['half-width Hangul filler', 'Fl\uFFA0ow'],
    ['capital I for l', 'FIow'],
    ['capital I for both l', 'CoIIabute'],
    ['digit 1 for l', 'F1ow'],
    ['reserved word glued to a suffix', 'CollabuteAI'],
    ['two reserved words glued together', 'CollabuteFlow'],
    ['camel case', 'FlowBot'],
    ['trailing digit', 'Flow2'],
    ['trademark sign', 'Flow\u2122'],
    ['Latin f with hook', '\u0192low'],
    ['capital F with hook', '\u0191low'],
    ['small capitals', '\uA730\u029F\u1D0F\u1D21'],
    ['Greek digamma', '\u03DClow'],
    ['Armenian o', 'Fl\u0585w'],
    ['Canadian syllabics', '\u15B4low'],
    ['vv for w', 'Flovv'],
    ['spaced letters', 'F l o w'],
    ['hyphenated letters', 'F-l-o-w'],
    ['dotted letters', 'F.l.o.w'],
    ['zero-width joiner', 'Fl\u200Dow'],
    ['zero-width non-joiner', 'Collab\u200Cute'],
  ])('replaces a label impersonating Flow or Collabute: %s', (_case, label) => {
    expect(isReservedAgentLabel(label)).toBe(true);
    expect(resolveAgentLabel(label)).toBe(FALLBACK_AGENT_LABEL);
  });

  it.each([
    'Claude Code',
    'Workflow runner',
    'Overflow',
    'Flowise',
    'Codex',
    'Implementation agent',
    'Cursor',
    'Cursor (acme/web)',
    '\u{1F469}\u200D\u{1F4BB} Dev',
    '\u0645\u06CC\u200C\u062E\u0648\u0627\u0647\u0645',
  ])('keeps a normal label: %s', (label) => {
    expect(isReservedAgentLabel(label)).toBe(false);
    expect(resolveAgentLabel(label)).toBe(label);
  });

  it('stores the normalised label without format characters', () => {
    expect(normalizeAgentLabel('  Claude\u200B\u202E  Code\n ')).toBe('Claude Code');
    expect(resolveAgentLabel('Claude\u200B Code\u0007')).toBe('Claude Code');
    expect(resolveAgentLabel('\uFF23laude')).toBe('Claude');
  });

  it('uses the next candidate when one is blank, and caps the length', () => {
    expect(resolveAgentLabel('\u200B ', undefined, 'codex-cli')).toBe('codex-cli');
    expect(resolveAgentLabel(null, undefined)).toBe(FALLBACK_AGENT_LABEL);
    expect(resolveAgentLabel('x'.repeat(200))).toHaveLength(80);
  });
});

describe('createNotificationSchema with AGENT_MESSAGE', () => {
  const valid = {
    userId: 'user_1',
    organizationId: 'org_1',
    type: 'AGENT_MESSAGE',
    title: '  Flow finished your brief  ',
    description: 'Three items need you.',
    sourceId: 'flow',
    actionUrl: '/activity',
    metadata: { agent: { id: 'flow', label: 'Flow' }, priority: 'high' },
  };

  it('accepts the contract and fills in category and sourceType', () => {
    const parsed = createNotificationSchema.parse(valid);
    expect(parsed).toMatchObject({
      type: 'AGENT_MESSAGE',
      title: 'Flow finished your brief',
      category: 'AGENT_MESSAGES',
      sourceType: 'AGENT',
      sourceId: 'flow',
      metadata: { agent: { id: 'flow', label: 'Flow' }, priority: 'high' },
    });
  });

  it.each([
    ['long title', { title: 'x'.repeat(121) }],
    ['long description', { description: 'x'.repeat(2001) }],
    ['http actionUrl', { actionUrl: 'http://example.com' }],
    ['missing metadata', { metadata: undefined }],
    ['bad priority', { metadata: { agent: { id: 'flow', label: 'Flow' }, priority: 'urgent' } }],
    ['missing agent label', { metadata: { agent: { id: 'flow' }, priority: 'normal' } }],
    [
      'extra metadata key',
      { metadata: { agent: { id: 'flow', label: 'Flow' }, priority: 'normal', icon: 'x' } },
    ],
    ['wrong sourceType', { sourceType: 'MEETING' }],
    ['wrong category', { category: 'MEETING_SUMMARY' }],
  ])('rejects %s', (_label, override) => {
    expect(createNotificationSchema.safeParse({ ...valid, ...override }).success).toBe(false);
  });

  it('defaults metadata.priority to normal', () => {
    const parsed = createNotificationSchema.parse({
      ...valid,
      metadata: { agent: { id: 'flow', label: 'Flow' } },
    });
    expect(parsed.metadata).toEqual({ agent: { id: 'flow', label: 'Flow' }, priority: 'normal' });
  });

  it('leaves other notification types unchanged', () => {
    const input = {
      userId: 'user_1',
      organizationId: 'org_1',
      type: 'TASK_CREATED',
      title: 'x'.repeat(300),
      actionUrl: 'http://legacy.example.com',
    };
    expect(createNotificationSchema.parse(input)).toEqual(input);
  });
});

describe('InboxController.createInternal with AGENT_MESSAGE', () => {
  function controller() {
    const inboxService = { create: jest.fn(async () => ({ notification: { id: 'notif_1' } })) };
    const config = {
      get: (key: string) => (key === 'INTERNAL_SERVICE_KEY' ? 'secret' : undefined),
    };
    return {
      inboxService,
      controller: new InboxController(inboxService as never, config as never),
    };
  }

  it('creates an AGENT_MESSAGE item for meeting-service', async () => {
    const { controller: ctrl, inboxService } = controller();

    await ctrl.createInternal('secret', {
      userId: 'user_1',
      organizationId: 'org_1',
      type: 'AGENT_MESSAGE',
      title: 'Flow finished your brief',
      sourceType: 'AGENT',
      sourceId: 'flow',
      category: 'AGENT_MESSAGES',
      metadata: { agent: { id: 'flow', label: 'Flow' }, priority: 'normal' },
    });

    expect(inboxService.create).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'AGENT_MESSAGE',
        category: 'AGENT_MESSAGES',
        sourceType: 'AGENT',
        sourceId: 'flow',
        metadata: { agent: { id: 'flow', label: 'Flow' }, priority: 'normal' },
      }),
    );
  });

  const agentBody = {
    userId: 'user_1',
    organizationId: 'org_1',
    type: 'AGENT_MESSAGE',
    title: 'Flow finished your brief',
    metadata: { agent: { id: 'flow', label: 'Flow' }, priority: 'normal' },
  };

  it.each([
    ['missing metadata', { metadata: undefined }],
    ['wrong category', { category: 'MEETING_SUMMARY' }],
    ['wrong sourceType', { sourceType: 'MEETING' }],
    [
      'extra metadata keys',
      { metadata: { agent: { id: 'flow', label: 'Flow' }, priority: 'normal', avatar: 'x' } },
    ],
    [
      'extra agent keys',
      { metadata: { agent: { id: 'flow', label: 'Flow', verified: true }, priority: 'normal' } },
    ],
    [
      'label over 80 characters',
      { metadata: { agent: { id: 'flow', label: 'x'.repeat(81) }, priority: 'normal' } },
    ],
    ['title over 120 characters', { title: 'x'.repeat(121) }],
  ])('rejects %s', async (_case, override) => {
    const { controller: ctrl, inboxService } = controller();

    await expect(
      ctrl.createInternal('secret', { ...agentBody, ...override }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(inboxService.create).not.toHaveBeenCalled();
  });

  it('never calls the live push (meeting-service emits its own socket event)', async () => {
    const originalFetch = global.fetch;
    const fetchMock = jest.fn(async () => ({ ok: true, status: 200 }));
    global.fetch = fetchMock as never;
    try {
      const values = jest.fn().mockReturnValue({
        returning: jest.fn().mockResolvedValue([
          {
            id: 'notif_1',
            ...agentBody,
            category: 'AGENT_MESSAGES',
            sourceType: 'AGENT',
            read: false,
            createdAt: new Date('2026-10-30T10:00:00Z'),
          },
        ]),
      });
      const inbox = new InboxService(
        { db: { insert: jest.fn().mockReturnValue({ values }) } } as never,
        { getDeliveryMode: jest.fn(async () => 'IMMEDIATE') } as never,
      );
      const create = jest.spyOn(inbox, 'create');
      const config = {
        get: (key: string) =>
          ({ INTERNAL_SERVICE_KEY: 'secret', MEETING_SERVICE_URL: 'http://meeting:3001' })[key],
      };
      const ctrl = new InboxController(inbox, config as never);

      await ctrl.createInternal('secret', agentBody);
      await new Promise((resolve) => setImmediate(resolve));

      expect(create).toHaveBeenCalledTimes(1);
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      global.fetch = originalFetch;
    }
  });

  it('rejects an AGENT_MESSAGE with a disallowed actionUrl', async () => {
    const { controller: ctrl, inboxService } = controller();

    await expect(
      ctrl.createInternal('secret', {
        userId: 'user_1',
        organizationId: 'org_1',
        type: 'AGENT_MESSAGE',
        title: 'Hi',
        actionUrl: 'javascript:alert(1)',
        metadata: { agent: { id: 'flow', label: 'Flow' }, priority: 'normal' },
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(inboxService.create).not.toHaveBeenCalled();
  });
});
