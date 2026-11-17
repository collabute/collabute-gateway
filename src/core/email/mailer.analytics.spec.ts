import { SESv2Client } from '@aws-sdk/client-sesv2';
import { createElement } from 'react';
import type { ConfigService } from '@/core/config/config.service';
import type { EmailAnalyticsService } from './analytics/email-analytics.service';
import { templateNameFor } from './email-sender.worker';
import { kebabTemplateName, MailerService } from './mailer.service';

describe('MailerService analytics recording', () => {
  let sendSpy: jest.SpyInstance;
  let recordSent: jest.Mock;
  const config = { get: (key: string) => (key === 'EMAIL_FROM_ADDRESS' ? 'team@collabute.ai' : undefined) };

  const mailer = (analytics?: Partial<EmailAnalyticsService>) =>
    new MailerService(config as unknown as ConfigService, analytics as EmailAnalyticsService | undefined);

  beforeEach(() => {
    recordSent = jest.fn().mockResolvedValue(undefined);
    sendSpy = jest
      .spyOn(SESv2Client.prototype, 'send')
      .mockImplementation(() => Promise.resolve({ MessageId: 'ses-msg-1' }));
  });

  afterEach(() => sendSpy.mockRestore());

  it('records each sent email with its template, recipients, tags and rendered HTML', async () => {
    await mailer({ recordSent }).send({
      from: 'Collabute AI <team@collabute.ai>',
      to: 'ada@example.com',
      bcc: 'team@collabute.com',
      subject: 'Hello',
      react: createElement('p', null, 'Hello Ada'),
      template: 'smoke-test',
      userId: 'user_1',
      organizationId: 'org_1',
      tags: [{ name: 'source', value: 'test' }],
    });

    expect(recordSent).toHaveBeenCalledWith({
      sesMessageId: 'ses-msg-1',
      template: 'smoke-test',
      subject: 'Hello',
      from: 'Collabute AI <team@collabute.ai>',
      to: ['ada@example.com'],
      cc: undefined,
      bcc: ['team@collabute.com'],
      userId: 'user_1',
      organizationId: 'org_1',
      tags: { source: 'test' },
      html: expect.stringContaining('Hello Ada'),
    });
  });

  it('groups untagged sends under "other"', async () => {
    await mailer({ recordSent }).send({ from: 'team@collabute.ai', to: 'a@example.com', subject: 'x', text: 'x' });
    expect(recordSent).toHaveBeenCalledWith(expect.objectContaining({ template: 'other', html: undefined }));
  });

  it('still returns the message id when recording fails', async () => {
    recordSent.mockRejectedValue(new Error('db down'));
    await expect(
      mailer({ recordSent }).send({ from: 'team@collabute.ai', to: 'a@example.com', subject: 'x', text: 'x' }),
    ).resolves.toEqual({ messageId: 'ses-msg-1' });
  });

  it('sends without recording when analytics is not wired', async () => {
    await expect(
      mailer().send({ from: 'team@collabute.ai', to: 'a@example.com', subject: 'x', text: 'x' }),
    ).resolves.toEqual({ messageId: 'ses-msg-1' });
  });

  it('does not record an email SES refused', async () => {
    sendSpy.mockImplementation(() => Promise.reject(new Error('MessageRejected')));
    await expect(
      mailer({ recordSent }).send({ from: 'team@collabute.ai', to: 'a@example.com', subject: 'x', text: 'x' }),
    ).rejects.toThrow('MessageRejected');
    expect(recordSent).not.toHaveBeenCalled();
  });
});

describe('template names', () => {
  it('names worker emails by digest, transactional kind or notification type', () => {
    expect(templateNameFor({ kind: 'digest', dedupeKey: 'k', userId: 'u', title: 't' })).toBe('digest');
    expect(
      templateNameFor({ kind: 'transactional', transactionalKind: 'FOUNDER_NOTE', dedupeKey: 'k', userId: 'u', title: 't' }),
    ).toBe('founder-note');
    expect(
      templateNameFor({ kind: 'notification', notificationType: 'MEETING_COMPLETED', dedupeKey: 'k', userId: 'u', title: 't' }),
    ).toBe('meeting-completed');
    expect(kebabTemplateName('NEW_USER_REGISTERED')).toBe('new-user-registered');
  });
});
