import { ServiceUnavailableException } from '@nestjs/common';
import type { ConfigService } from '@/core/config/config.service';
import type { MailerService } from '@/core/email/mailer.service';
import type { DrizzleService } from '@/database/drizzle.service';
import { SupportRequestsService } from './support-requests.service';

const request = {
  id: 'req_1',
  type: 'support',
  name: 'Ada Lovelace',
  email: 'ada@example.com',
  description: 'The recorder stopped.',
  status: 'open',
  answeredAt: null,
  createdAt: new Date('2026-11-01T10:00:00.000Z'),
};

describe('SupportRequestsService', () => {
  let send: jest.Mock;
  let isConfigured: jest.Mock;
  let insertValues: jest.Mock;
  let service: SupportRequestsService;

  beforeEach(() => {
    send = jest.fn().mockResolvedValue({ messageId: 'ses-msg-1' });
    isConfigured = jest.fn().mockReturnValue(true);
    insertValues = jest.fn(() => ({
      returning: jest.fn().mockResolvedValue([{ ...request, id: 'row_1' }]),
    }));
    const db = {
      insert: jest.fn(() => ({ values: insertValues })),
      select: jest.fn(() => ({
        from: () => ({ where: () => ({ limit: jest.fn().mockResolvedValue([request]) }) }),
      })),
      update: jest.fn(() => ({ set: () => ({ where: jest.fn().mockResolvedValue(undefined) }) })),
    };
    const config: Record<string, string> = {
      EMAIL_FROM_ADDRESS: 'team@collabute.ai',
      EMAIL_FROM_NAME: 'Collabute AI',
      LANDING_URL: 'https://collabute.ai',
    };

    service = new SupportRequestsService(
      { db } as unknown as DrizzleService,
      { get: (key: string) => config[key] } as unknown as ConfigService,
      { send, isConfigured } as unknown as MailerService,
    );
  });

  describe('createRequest', () => {
    const input = {
      type: 'support' as const,
      name: 'Ada Lovelace',
      email: 'ada@example.com',
      description: 'The recorder stopped.',
      website: '',
    };

    it('sends the notice to the team inbox from the configured sender', async () => {
      await expect(service.createRequest(input)).resolves.toBe('created');

      expect(send).toHaveBeenCalledWith(
        expect.objectContaining({
          from: 'Collabute AI <team@collabute.ai>',
          to: 'team@collabute.com',
          replyTo: 'ada@example.com',
        }),
      );
    });

    it('saves the request and skips the notice when the mailer is not configured', async () => {
      isConfigured.mockReturnValue(false);

      await expect(service.createRequest(input)).resolves.toBe('created');

      expect(insertValues).toHaveBeenCalledTimes(1);
      expect(send).not.toHaveBeenCalled();
    });

    it('still reports created when the notice fails', async () => {
      send.mockRejectedValue(new Error('throttled'));

      await expect(service.createRequest(input)).resolves.toBe('created');
    });
  });

  describe('reply', () => {
    it('sends from collabute.ai, copies and points replies at the collabute.com inbox, and stores the MessageId', async () => {
      await service.reply('req_1', 'We fixed it.', 'admin@collabute.com');

      expect(send).toHaveBeenCalledWith(
        expect.objectContaining({
          from: 'Collabute Team <team@collabute.ai>',
          to: 'ada@example.com',
          bcc: 'team@collabute.com',
          replyTo: 'team@collabute.com',
        }),
      );
      expect(insertValues).toHaveBeenCalledWith(
        expect.objectContaining({ resendEmailId: 'ses-msg-1', sentBy: 'admin@collabute.com' }),
      );
    });

    it('fails without recording a reply when the send fails', async () => {
      send.mockRejectedValue(new Error('throttled'));

      await expect(service.reply('req_1', 'We fixed it.', 'admin')).rejects.toBeInstanceOf(
        ServiceUnavailableException,
      );
      expect(insertValues).not.toHaveBeenCalled();
    });

    it('fails when the mailer is not configured', async () => {
      isConfigured.mockReturnValue(false);

      await expect(service.reply('req_1', 'We fixed it.', 'admin')).rejects.toBeInstanceOf(
        ServiceUnavailableException,
      );
      expect(send).not.toHaveBeenCalled();
    });
  });
});
