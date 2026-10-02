import { ServiceUnavailableException } from '@nestjs/common';
import type { ConfigService } from '@/core/config/config.service';
import type { DrizzleService } from '@/database/drizzle.service';
import { StartupGrantsService } from './startup-grants.service';

const mockSend = jest.fn();

jest.mock('resend', () => ({
  Resend: jest.fn().mockImplementation(() => ({
    emails: { send: (...args: unknown[]) => mockSend(...args) },
  })),
}));

const application = {
  name: 'Ada Lovelace',
  email: 'Ada@Example.com',
  company: 'Analytical Engines',
  site: 'analytical.example',
  website: '',
};

describe('StartupGrantsService', () => {
  let service: StartupGrantsService;
  let insertValues: jest.Mock;
  let config: Record<string, string | undefined>;

  beforeEach(() => {
    mockSend.mockReset();
    mockSend.mockResolvedValue({ data: { id: 'email_1' }, error: null });
    insertValues = jest.fn().mockResolvedValue(undefined);
    config = {
      RESEND_API_KEY: 're_test',
      EMAIL_FROM_ADDRESS: 'notifications@collabute.com',
      EMAIL_FROM_NAME: 'Collabute AI',
    };

    const drizzle = {
      db: {
        insert: jest.fn(() => ({
          values: insertValues,
        })),
      },
    };
    const configService = {
      get: (key: string) => config[key],
    };

    service = new StartupGrantsService(
      drizzle as unknown as DrizzleService,
      configService as unknown as ConfigService,
    );
  });

  it('returns created without storing or emailing when the honeypot is filled', async () => {
    const status = await service.createApplication({
      ...application,
      website: 'https://spam.example',
    });

    expect(status).toBe('created');
    expect(insertValues).not.toHaveBeenCalled();
    expect(mockSend).not.toHaveBeenCalled();
  });

  it('stores the application and emails the team', async () => {
    const status = await service.createApplication(application);

    expect(status).toBe('created');
    expect(insertValues).toHaveBeenCalledWith({
      name: 'Ada Lovelace',
      email: 'ada@example.com',
      company: 'Analytical Engines',
      site: 'analytical.example',
    });
    expect(mockSend).toHaveBeenCalledWith(
      expect.objectContaining({
        to: 'team@collabute.com',
        replyTo: 'ada@example.com',
        subject: '[Collabute] Startup grant - Ada Lovelace',
      }),
    );
  });

  it('does not store an application when email is not configured', async () => {
    config.RESEND_API_KEY = undefined;

    await expect(service.createApplication(application)).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
    expect(insertValues).not.toHaveBeenCalled();
  });

  it('keeps the stored application when the email send fails', async () => {
    mockSend.mockResolvedValue({ data: null, error: { message: 'blocked' } });

    await expect(service.createApplication(application)).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
    expect(insertValues).toHaveBeenCalledTimes(1);
  });
});
