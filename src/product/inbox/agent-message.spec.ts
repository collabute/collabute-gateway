import { BadRequestException } from '@nestjs/common';
import { isAllowedAgentActionUrl, notifyUserArgsSchema } from './agent-message';
import { createNotificationSchema } from './inbox.types';
import { InboxController } from './inbox.controller';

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
  ])('rejects %s', (url) => {
    expect(isAllowedAgentActionUrl(url)).toBe(false);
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
    ['wrong sourceType', { sourceType: 'MEETING' }],
    ['wrong category', { category: 'MEETING_SUMMARY' }],
  ])('rejects %s', (_label, override) => {
    expect(createNotificationSchema.safeParse({ ...valid, ...override }).success).toBe(false);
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
    const config = { get: (key: string) => (key === 'INTERNAL_SERVICE_KEY' ? 'secret' : undefined) };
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
