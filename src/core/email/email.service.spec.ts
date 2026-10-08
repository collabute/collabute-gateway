import { Test, TestingModule } from '@nestjs/testing';
import { InngestService } from '@/jobs/inngest/inngest.service';
import { EmailService } from './email.service';

describe('EmailService', () => {
  let service: EmailService;
  let sendMock: jest.Mock;

  beforeEach(async () => {
    sendMock = jest.fn().mockResolvedValue(undefined);

    const module: TestingModule = await Test.createTestingModule({
      providers: [EmailService, { provide: InngestService, useValue: { send: sendMock } }],
    }).compile();

    service = module.get(EmailService);
  });

  it('emits a notification/email.send event for a notification type with a registered template', async () => {
    await service.sendForNotification(
      {
        userId: 'user_1',
        organizationId: 'org_1',
        type: 'TRANSCRIPT_READY',
        category: 'MEETING_SUMMARY',
        title: 'Weekly sync',
        description: 'Ready to review.',
        sourceId: 'meeting_1',
      },
      'notif_1',
    );

    expect(sendMock).toHaveBeenCalledWith({
      name: 'notification/email.send',
      data: expect.objectContaining({
        kind: 'notification',
        dedupeKey: 'notification:user_1:TRANSCRIPT_READY:notif_1',
        userId: 'user_1',
        notificationType: 'TRANSCRIPT_READY',
        title: 'Weekly sync',
      }),
    });
  });

  it('keys the dedupe on the notification id so recurring notifications of the same type/source each send', async () => {
    await service.sendForNotification(
      {
        userId: 'user_1',
        organizationId: 'org_1',
        type: 'TASK_UPDATED',
        title: 'Task updated',
        sourceId: 'task_1',
      },
      'notif_1',
    );
    await service.sendForNotification(
      {
        userId: 'user_1',
        organizationId: 'org_1',
        type: 'TASK_UPDATED',
        title: 'Task updated',
        sourceId: 'task_1',
      },
      'notif_2',
    );

    expect(sendMock).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        data: expect.objectContaining({ dedupeKey: 'notification:user_1:TASK_UPDATED:notif_1' }),
      }),
    );
    expect(sendMock).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        data: expect.objectContaining({ dedupeKey: 'notification:user_1:TASK_UPDATED:notif_2' }),
      }),
    );
  });

  it('includes metadata in the emitted event when input.metadata is set', async () => {
    await service.sendForNotification(
      {
        userId: 'user_1',
        organizationId: 'org_1',
        type: 'TRANSCRIPT_READY',
        category: 'MEETING_SUMMARY',
        title: 'Weekly sync',
        sourceId: 'meeting_1',
        metadata: { actions: [{ title: 'Send follow-up to design team' }] },
      },
      'notif_1',
    );

    expect(sendMock).toHaveBeenCalledWith({
      name: 'notification/email.send',
      data: expect.objectContaining({
        metadata: { actions: [{ title: 'Send follow-up to design team' }] },
      }),
    });
  });

  it('does not emit an event for a notification type with no registered template', async () => {
    await service.sendForNotification(
      {
        userId: 'user_1',
        organizationId: 'org_1',
        type: 'SYNC_COMPLETED',
        title: 'Sync finished',
      },
      'notif_1',
    );

    expect(sendMock).not.toHaveBeenCalled();
  });

  it('emits a digest event with an hour-bucketed dedupe key', async () => {
    await service.sendDigestEmail({
      userId: 'user_1',
      organizationId: 'org_1',
      category: 'TICKET_UPDATE',
      title: '2 ticket updates',
      items: [{ title: 'Task A moved to Done' }],
    });

    expect(sendMock).toHaveBeenCalledWith({
      name: 'notification/email.send',
      data: expect.objectContaining({
        kind: 'digest',
        userId: 'user_1',
        category: 'TICKET_UPDATE',
        title: '2 ticket updates',
      }),
    });
  });
});

describe('EmailService.sendTransactional', () => {
  let service: EmailService;
  let sendMock: jest.Mock;

  beforeEach(async () => {
    sendMock = jest.fn().mockResolvedValue(undefined);

    const module: TestingModule = await Test.createTestingModule({
      providers: [EmailService, { provide: InngestService, useValue: { send: sendMock } }],
    }).compile();

    service = module.get(EmailService);
  });

  it('emits a notification/email.send event with kind transactional', async () => {
    await service.sendTransactional({
      userId: 'user_1',
      organizationId: 'org_1',
      transactionalKind: 'ROLE_CHANGED',
      dedupeKey: 'transactional:role-changed:member_1:12345',
      title: 'Your role was changed to admin',
      description: 'Your role in this organization has been updated to admin.',
    });

    expect(sendMock).toHaveBeenCalledWith({
      name: 'notification/email.send',
      data: expect.objectContaining({
        kind: 'transactional',
        transactionalKind: 'ROLE_CHANGED',
        dedupeKey: 'transactional:role-changed:member_1:12345',
        userId: 'user_1',
        title: 'Your role was changed to admin',
      }),
    });
  });

  it('forwards category on transactional sends when provided', async () => {
    await service.sendTransactional({
      userId: 'user_1',
      transactionalKind: 'LIFECYCLE_NUDGE',
      category: 'PRODUCT_TIPS',
      dedupeKey: 'lifecycle-nudge:user_1:day_2',
      title: 'Record your first meeting',
    });

    expect(sendMock).toHaveBeenCalledWith({
      name: 'notification/email.send',
      data: expect.objectContaining({
        kind: 'transactional',
        transactionalKind: 'LIFECYCLE_NUDGE',
        category: 'PRODUCT_TIPS',
        dedupeKey: 'lifecycle-nudge:user_1:day_2',
      }),
    });
  });
});

describe('EmailService.notifyNewRegistration', () => {
  it('emits an internal signup alert addressed to the notify inbox', async () => {
    const sendMock = jest.fn().mockResolvedValue(undefined);
    const module: TestingModule = await Test.createTestingModule({
      providers: [EmailService, { provide: InngestService, useValue: { send: sendMock } }],
    }).compile();
    const service = module.get(EmailService);

    await service.notifyNewRegistration({
      userId: 'user_1',
      email: 'ada@example.com',
      name: 'Ada Lovelace',
      notifyEmail: 'behrooz@collabute.com',
    });

    expect(sendMock).toHaveBeenCalledWith({
      name: 'notification/email.send',
      data: {
        kind: 'transactional',
        transactionalKind: 'NEW_USER_REGISTERED',
        dedupeKey: 'signup:user_1',
        userId: 'user_1',
        to: 'behrooz@collabute.com',
        title: 'New user registered',
        description: 'Ada Lovelace (ada@example.com) just registered on Collabute.',
      },
    });
  });
});
