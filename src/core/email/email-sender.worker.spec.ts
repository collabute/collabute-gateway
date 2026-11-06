import { Test, TestingModule } from '@nestjs/testing';
import { eq } from 'drizzle-orm';
import type { ReactElement } from 'react';
import { ConfigService } from '@/core/config/config.service';
import { DrizzleService } from '@/database/drizzle.service';
import { emailLog } from '@/database/schema';
import { EmailSenderWorker } from './email-sender.worker';
import { EMAIL_TEMPLATES } from './email-templates.registry';
import { MailerService } from './mailer.service';
import { TRANSACTIONAL_TEMPLATES } from './transactional-templates.registry';

const sendMock = jest.fn();
const isConfiguredMock = jest.fn();
const mailerMock = { send: sendMock, isConfigured: isConfiguredMock };

describe('EmailSenderWorker', () => {
  let worker: EmailSenderWorker;
  let insertValuesMock: jest.Mock;
  let updateSetMock: jest.Mock;
  let whereMock: jest.Mock;

  const baseNotificationData = {
    kind: 'notification' as const,
    dedupeKey: 'notification:user_1:TRANSCRIPT_READY:meeting_1',
    userId: 'user_1',
    organizationId: 'org_1',
    notificationType: 'TRANSCRIPT_READY' as const,
    category: 'MEETING_SUMMARY',
    title: 'Weekly sync',
    description: 'Ready to review.',
  };

  beforeEach(async () => {
    jest.clearAllMocks();
    sendMock.mockResolvedValue({ messageId: 'ses_msg_1' });
    isConfiguredMock.mockReturnValue(true);

    insertValuesMock = jest.fn().mockReturnValue({
      returning: jest.fn().mockResolvedValue([{ id: 'log_1' }]),
    });
    whereMock = jest.fn().mockResolvedValue(undefined);
    updateSetMock = jest.fn().mockReturnValue({ where: whereMock });

    const usersRow = { email: 'user@example.com', name: 'Test User' };
    const db = {
      insert: jest.fn().mockReturnValue({ values: insertValuesMock }),
      update: jest.fn().mockReturnValue({ set: updateSetMock }),
      select: jest.fn().mockReturnValue({
        from: jest.fn().mockReturnValue({
          where: jest.fn().mockReturnValue({ limit: jest.fn().mockResolvedValue([usersRow]) }),
        }),
      }),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        EmailSenderWorker,
        {
          provide: ConfigService,
          useValue: {
            get: jest.fn((key: string) => {
              if (key === 'EMAIL_FROM_ADDRESS') return 'notifications@collabute.com';
              if (key === 'EMAIL_FROM_NAME') return 'Collabute AI';
              if (key === 'EMAIL_PREFERENCE_TOKEN_SECRET') return 'a'.repeat(32);
              if (key === 'BACKEND_URL') return 'https://gateway.collabute.com';
              return undefined;
            }),
          },
        },
        { provide: DrizzleService, useValue: { db } },
        { provide: MailerService, useValue: mailerMock },
      ],
    }).compile();

    worker = module.get(EmailSenderWorker);
  });

  it('claims a dedupe slot and returns the new log id', async () => {
    const result = await worker.claimDedupeSlot(baseNotificationData);
    expect(result).toEqual({ claimed: true, logId: 'log_1' });
  });

  it('returns claimed:false when the dedupe key already exists', async () => {
    insertValuesMock.mockReturnValue({
      returning: jest.fn().mockRejectedValue(Object.assign(new Error('duplicate'), { code: '23505' })),
    });

    const result = await worker.claimDedupeSlot(baseNotificationData);
    expect(result).toEqual({ claimed: false });
  });

  it('renders the registered template and sends via the mailer, marking the log SENT', async () => {
    await worker.renderAndSend(baseNotificationData, 'log_1');

    expect(sendMock).toHaveBeenCalledWith(
      expect.objectContaining({
        from: 'Collabute AI <notifications@collabute.com>',
        to: 'user@example.com',
        subject: expect.stringContaining('Weekly sync'),
      }),
    );
    expect(updateSetMock).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'SENT', resendMessageId: 'ses_msg_1' }),
    );
  });

  it('sends from "Collabute AI" even when EMAIL_FROM_ADDRESS is a bare team@ address', async () => {
    const usersRow = { email: 'user@example.com', name: 'Test User' };
    const db = {
      insert: jest.fn(),
      update: jest.fn().mockReturnValue({ set: updateSetMock }),
      select: jest.fn().mockReturnValue({
        from: jest.fn().mockReturnValue({
          where: jest.fn().mockReturnValue({ limit: jest.fn().mockResolvedValue([usersRow]) }),
        }),
      }),
    };
    const module = await Test.createTestingModule({
      providers: [
        EmailSenderWorker,
        {
          provide: ConfigService,
          useValue: {
            get: jest.fn((key: string) => {
              if (key === 'EMAIL_FROM_ADDRESS') return 'team@collabute.com';
              if (key === 'EMAIL_FROM_NAME') return 'Collabute AI';
              if (key === 'EMAIL_PREFERENCE_TOKEN_SECRET') return 'a'.repeat(32);
              if (key === 'BACKEND_URL') return 'https://gateway.collabute.com';
              return undefined;
            }),
          },
        },
        { provide: DrizzleService, useValue: { db } },
        { provide: MailerService, useValue: mailerMock },
      ],
    }).compile();
    const teamAddressWorker = module.get(EmailSenderWorker);

    await teamAddressWorker.renderAndSend(baseNotificationData, 'log_1');

    expect(sendMock).toHaveBeenCalledWith(
      expect.objectContaining({ from: 'Collabute AI <team@collabute.com>' }),
    );
  });

  it("buildEmail's notification-kind path passes metadata through to the template call", async () => {
    const templateSpy = jest
      .fn()
      .mockReturnValue({ subject: 'stub subject', react: null as unknown as ReactElement });
    const originalTemplate = EMAIL_TEMPLATES.TRANSCRIPT_READY;
    EMAIL_TEMPLATES.TRANSCRIPT_READY = templateSpy;

    try {
      await worker.renderAndSend(
        { ...baseNotificationData, metadata: { actions: [{ title: 'Follow up' }] } },
        'log_1',
      );

      expect(templateSpy).toHaveBeenCalledWith(
        expect.objectContaining({ metadata: { actions: [{ title: 'Follow up' }] } }),
        expect.any(String),
      );
    } finally {
      EMAIL_TEMPLATES.TRANSCRIPT_READY = originalTemplate;
    }
  });

  it('renders the digest template when kind is digest', async () => {
    await worker.renderAndSend(
      {
        kind: 'digest',
        dedupeKey: 'digest:user_1:TICKET_UPDATE:2026070510',
        userId: 'user_1',
        organizationId: 'org_1',
        category: 'TICKET_UPDATE',
        title: '2 ticket updates',
        items: [{ title: 'Task A moved to Done' }],
      },
      'log_1',
    );

    expect(sendMock).toHaveBeenCalledWith(expect.objectContaining({ subject: '2 ticket updates' }));
  });

  it('throws when the mailer fails, without marking the log (Inngest retries the step)', async () => {
    sendMock.mockRejectedValue(new Error('rate limited'));

    await expect(worker.renderAndSend(baseNotificationData, 'log_1')).rejects.toThrow('rate limited');
    expect(updateSetMock).not.toHaveBeenCalled();
  });

  it('marks the log FAILED for a permanently missing recipient, without throwing', async () => {
    const db = {
      insert: jest.fn(),
      update: jest.fn().mockReturnValue({ set: updateSetMock }),
      select: jest.fn().mockReturnValue({
        from: jest.fn().mockReturnValue({
          where: jest.fn().mockReturnValue({ limit: jest.fn().mockResolvedValue([]) }),
        }),
      }),
    };
    const module = await Test.createTestingModule({
      providers: [
        EmailSenderWorker,
        {
          provide: ConfigService,
          useValue: { get: jest.fn(() => 'a'.repeat(32)) },
        },
        { provide: DrizzleService, useValue: { db } },
        { provide: MailerService, useValue: mailerMock },
      ],
    }).compile();
    const noRecipientWorker = module.get(EmailSenderWorker);

    await noRecipientWorker.renderAndSend(baseNotificationData, 'log_1');

    expect(updateSetMock).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'FAILED', error: 'Recipient user not found' }),
    );
  });

  it('isSenderConfigured returns true when the mailer is configured', () => {
    expect(worker.isSenderConfigured()).toBe(true);
  });

  it('skips sending without touching the log when the mailer is not configured', async () => {
    isConfiguredMock.mockReturnValue(false);

    await worker.renderAndSend(baseNotificationData, 'log_1');

    expect(sendMock).not.toHaveBeenCalled();
    expect(updateSetMock).not.toHaveBeenCalled();
  });

  it('isSenderConfigured returns false when the mailer is not configured', async () => {
    isConfiguredMock.mockReturnValue(false);
    const module = await Test.createTestingModule({
      providers: [
        EmailSenderWorker,
        { provide: ConfigService, useValue: { get: jest.fn(() => undefined) } },
        { provide: DrizzleService, useValue: { db: {} } },
        { provide: MailerService, useValue: mailerMock },
      ],
    }).compile();
    const workerNoKey = module.get(EmailSenderWorker);

    expect(workerNoKey.isSenderConfigured()).toBe(false);
  });

  it('omits the preference-management link (without throwing) when EMAIL_PREFERENCE_TOKEN_SECRET is not configured', async () => {
    const usersRow = { email: 'user@example.com', name: 'Test User' };
    const db = {
      insert: jest.fn(),
      update: jest.fn().mockReturnValue({ set: updateSetMock }),
      select: jest.fn().mockReturnValue({
        from: jest.fn().mockReturnValue({
          where: jest.fn().mockReturnValue({ limit: jest.fn().mockResolvedValue([usersRow]) }),
        }),
      }),
    };
    const module = await Test.createTestingModule({
      providers: [
        EmailSenderWorker,
        {
          provide: ConfigService,
          useValue: {
            get: jest.fn((key: string) => {
              if (key === 'EMAIL_FROM_ADDRESS') return 'notifications@collabute.com';
              if (key === 'EMAIL_FROM_NAME') return 'Collabute AI';
              // EMAIL_PREFERENCE_TOKEN_SECRET intentionally left unset
              if (key === 'BACKEND_URL') return 'https://gateway.collabute.com';
              return undefined;
            }),
          },
        },
        { provide: DrizzleService, useValue: { db } },
        { provide: MailerService, useValue: mailerMock },
      ],
    }).compile();
    const workerNoSecret = module.get(EmailSenderWorker);

    const templateSpy = jest
      .fn()
      .mockReturnValue({ subject: 'stub subject', react: null as unknown as ReactElement });
    const originalTemplate = EMAIL_TEMPLATES.TRANSCRIPT_READY;
    EMAIL_TEMPLATES.TRANSCRIPT_READY = templateSpy;

    try {
      await workerNoSecret.renderAndSend(baseNotificationData, 'log_1');

      expect(templateSpy).toHaveBeenCalledWith(expect.anything(), undefined);
      expect(sendMock).toHaveBeenCalled();
      expect(updateSetMock).toHaveBeenCalledWith(
        expect.objectContaining({ status: 'SENT', resendMessageId: 'ses_msg_1' }),
      );
    } finally {
      EMAIL_TEMPLATES.TRANSCRIPT_READY = originalTemplate;
    }
  });

  it('markSendFailed updates the log row found by dedupeKey', async () => {
    const dedupeKey = 'notification:user_1:TRANSCRIPT_READY:meeting_1';
    await worker.markSendFailed(dedupeKey, 'exhausted retries');
    expect(updateSetMock).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'FAILED', error: 'exhausted retries' }),
    );
    expect(whereMock).toHaveBeenCalledWith(eq(emailLog.dedupeKey, dedupeKey));
  });
});

describe('EmailSenderWorker — transactional emails', () => {
  let worker: EmailSenderWorker;

  beforeEach(async () => {
    jest.clearAllMocks();
    sendMock.mockResolvedValue({ messageId: 'ses_msg_1' });
    isConfiguredMock.mockReturnValue(true);

    const usersRow = { email: 'user@example.com', name: 'Test User' };
    const db = {
      insert: jest.fn().mockReturnValue({
        values: jest.fn().mockReturnValue({ returning: jest.fn().mockResolvedValue([{ id: 'log_1' }]) }),
      }),
      update: jest.fn().mockReturnValue({ set: jest.fn().mockReturnValue({ where: jest.fn() }) }),
      select: jest.fn().mockReturnValue({
        from: jest.fn().mockReturnValue({
          where: jest.fn().mockReturnValue({ limit: jest.fn().mockResolvedValue([usersRow]) }),
        }),
      }),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        EmailSenderWorker,
        {
          provide: ConfigService,
          useValue: {
            get: jest.fn((key: string) => {
              if (key === 'EMAIL_FROM_ADDRESS') return 'notifications@collabute.com';
              if (key === 'EMAIL_FROM_NAME') return 'Collabute AI';
              if (key === 'EMAIL_PREFERENCE_TOKEN_SECRET') return 'a'.repeat(32);
              if (key === 'BACKEND_URL') return 'https://gateway.collabute.com';
              return undefined;
            }),
          },
        },
        { provide: DrizzleService, useValue: { db } },
        { provide: MailerService, useValue: mailerMock },
      ],
    }).compile();

    worker = module.get(EmailSenderWorker);
  });

  it('renders a transactional template and sends via the mailer', async () => {
    // TRANSACTIONAL_TEMPLATES is empty at this point in the plan (Task 2 registers
    // ROLE_CHANGED); temporarily register a stub here to exercise the wiring, the
    // same pattern used above for EMAIL_TEMPLATES.TRANSCRIPT_READY.
    const originalTemplate = TRANSACTIONAL_TEMPLATES.ROLE_CHANGED;
    TRANSACTIONAL_TEMPLATES.ROLE_CHANGED = (data) => ({
      subject: data.title,
      react: null as unknown as ReactElement,
    });

    try {
      await worker.renderAndSend(
        {
          kind: 'transactional',
          dedupeKey: 'transactional:role-changed:member_1:12345',
          userId: 'user_1',
          organizationId: 'org_1',
          transactionalKind: 'ROLE_CHANGED',
          title: 'Your role was changed to admin',
          description: 'Your role in this organization has been updated to admin.',
        },
        'log_1',
      );

      expect(sendMock).toHaveBeenCalledWith(
        expect.objectContaining({ subject: expect.stringContaining('admin') }),
      );
    } finally {
      TRANSACTIONAL_TEMPLATES.ROLE_CHANGED = originalTemplate;
    }
  });

  it('sends a new-user alert to the override inbox without a preference link', async () => {
    await worker.renderAndSend(
      {
        kind: 'transactional',
        dedupeKey: 'signup:user_1',
        userId: 'user_1',
        transactionalKind: 'NEW_USER_REGISTERED',
        to: 'behrooz@collabute.com',
        title: 'New user registered',
        description: 'Ada Lovelace (ada@example.com) just registered on Collabute.',
      },
      'log_1',
    );

    const sent = sendMock.mock.calls[0][0] as {
      to: string;
      subject: string;
      react: ReactElement & { props: { preferenceUrl?: string } };
    };
    expect(sent.to).toBe('behrooz@collabute.com');
    expect(sent.subject).toBe('New user registered');
    expect(sent.react.props.preferenceUrl).toBeUndefined();
    expect(JSON.stringify(sent.react)).toContain(
      'Ada Lovelace (ada@example.com) just registered on Collabute.',
    );
  });

  it('throws when no transactional template is registered for the given kind (a real bug, not a silent skip)', async () => {
    // All 5 TransactionalEmailKind values are registered as of Task 4;
    // temporarily unregister one to exercise the missing-template guard,
    // the same stash/restore pattern used above.
    const originalTemplate = TRANSACTIONAL_TEMPLATES.PAYMENT_FAILED;
    delete TRANSACTIONAL_TEMPLATES.PAYMENT_FAILED;

    try {
      await expect(
        worker.renderAndSend(
          {
            kind: 'transactional',
            dedupeKey: 'transactional:unregistered:1',
            userId: 'user_1',
            transactionalKind: 'PAYMENT_FAILED',
            title: 'Test',
          },
          'log_1',
        ),
      ).rejects.toThrow('No transactional email template registered for PAYMENT_FAILED');
    } finally {
      TRANSACTIONAL_TEMPLATES.PAYMENT_FAILED = originalTemplate;
    }
  });
});
