import {
  ConflictException,
  GoneException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { BillingService } from '@/commerce/billing/billing.service';
import type { ConfigService } from '@/core/config/config.service';
import type { MailerService } from '@/core/email/mailer.service';
import type { DrizzleService } from '@/database/drizzle.service';
import { grantPromotionCode, hashClaimToken, StartupGrantsService } from './startup-grants.service';

const mockSend = jest.fn();
const mockCreatePromotionCode = jest.fn();

jest.mock('stripe', () => ({
  __esModule: true,
  default: jest.fn().mockImplementation(() => ({
    promotionCodes: { create: (...args: unknown[]) => mockCreatePromotionCode(...args) },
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
    mockSend.mockResolvedValue({ messageId: 'email_1' });
    insertValues = jest.fn().mockResolvedValue(undefined);
    config = {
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

    const mailer = {
      send: mockSend,
      isConfigured: () => Boolean(config.EMAIL_FROM_ADDRESS),
    };

    service = new StartupGrantsService(
      drizzle as unknown as DrizzleService,
      configService as unknown as ConfigService,
      {} as BillingService,
      mailer as unknown as MailerService,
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
      role: null,
      teamSize: null,
      stage: null,
      backer: null,
      useCase: null,
      source: null,
    });
    expect(mockSend).toHaveBeenCalledWith(
      expect.objectContaining({
        to: 'team@collabute.com',
        replyTo: 'ada@example.com',
        subject: '[Collabute] Startup grant - Ada Lovelace',
      }),
    );
  });

  it('stores the application details and includes them in the team email', async () => {
    await service.createApplication({
      ...application,
      role: 'Founder / CEO',
      teamSize: '1–5',
      stage: 'Pre-seed',
      backer: '  Antler  ',
      useCase: 'Keep decisions from standups attached to Linear tickets.',
      source: '',
    });

    expect(insertValues).toHaveBeenCalledWith(
      expect.objectContaining({
        role: 'Founder / CEO',
        teamSize: '1–5',
        stage: 'Pre-seed',
        backer: 'Antler',
        useCase: 'Keep decisions from standups attached to Linear tickets.',
        source: null,
      }),
    );
    const [message] = mockSend.mock.calls[0] as [{ text: string }];
    const text = message.text;
    expect(text).toContain('Role: Founder / CEO');
    expect(text).toContain('Stage: Pre-seed');
    expect(text).toContain('Accelerator or lead investor: Antler');
    expect(text).toContain('Keep decisions from standups attached to Linear tickets.');
    expect(text).toContain('Heard about us: -');
  });

  it('does not store an application when email is not configured', async () => {
    config.EMAIL_FROM_ADDRESS = undefined;

    await expect(service.createApplication(application)).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
    expect(insertValues).not.toHaveBeenCalled();
  });

  it('keeps the stored application when the email send fails', async () => {
    mockSend.mockRejectedValue(new Error('blocked'));

    await expect(service.createApplication(application)).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
    expect(insertValues).toHaveBeenCalledTimes(1);
  });
});

describe('StartupGrantsService decisions', () => {
  const pending = {
    id: 'app_1',
    name: 'Ada Lovelace',
    email: 'ada@example.com',
    company: 'Analytical Engines',
    site: 'analytical.example',
    status: 'pending',
    decidedAt: null,
    createdAt: new Date('2026-10-02T00:00:00.000Z'),
  };

  function buildService(row: typeof pending | undefined) {
    const updateReturning = jest.fn().mockResolvedValue(row ? [{ ...row, status: 'approved' }] : []);
    const updateSet = jest.fn(() => ({
      where: jest.fn(() => ({
        returning: updateReturning,
      })),
    }));
    const drizzle = {
      db: {
        select: jest.fn(() => ({
          from: jest.fn(() => ({
            where: jest.fn(() => ({
              limit: jest.fn().mockResolvedValue(row ? [row] : []),
            })),
          })),
        })),
        update: jest.fn(() => ({ set: updateSet })),
      },
    };
    const configService = {
      get: (key: string) =>
        ({
          EMAIL_FROM_ADDRESS: 'notifications@collabute.com',
          EMAIL_FROM_NAME: 'Collabute AI',
          STRIPE_SECRET_KEY: 'sk_test',
          LANDING_URL: 'https://collabute.ai',
        })[key],
    };

    return {
      service: new StartupGrantsService(
        drizzle as unknown as DrizzleService,
        configService as unknown as ConfigService,
        {} as BillingService,
        { send: mockSend, isConfigured: () => true } as unknown as MailerService,
      ),
      updateReturning,
      updateSet,
    };
  }

  beforeEach(() => {
    mockSend.mockReset();
    mockSend.mockResolvedValue({ messageId: 'email_2' });
    mockCreatePromotionCode.mockReset();
    mockCreatePromotionCode.mockResolvedValue({ id: 'promo_1', code: 'ANALYTICALEN-1A2B3C' });
  });

  it('creates a grant code, emails the applicant, and stores an approval', async () => {
    const { service, updateReturning, updateSet } = buildService(pending);

    await service.decideApplication('app_1', 'approved');

    expect(mockCreatePromotionCode).toHaveBeenCalledWith(
      expect.objectContaining({
        coupon: 'startup-grant-12mo',
        max_redemptions: 1,
        metadata: { startup_grant_application_id: 'app_1' },
      }),
    );
    expect(mockSend).toHaveBeenCalledWith(
      expect.objectContaining({
        to: 'ada@example.com',
        subject: 'Congratulations! Analytical Engines gets 12 months of Collabute free',
      }),
    );
    expect(updateSet).toHaveBeenCalledWith(
      expect.objectContaining({
        promotionCodeId: 'promo_1',
        promotionCode: 'ANALYTICALEN-1A2B3C',
        claimTokenHash: expect.stringMatching(/^[a-f0-9]{64}$/),
        claimExpiresAt: expect.any(Date),
      }),
    );
    expect(updateReturning).toHaveBeenCalled();
  });

  it('does not email an approval when the grant code cannot be created', async () => {
    mockCreatePromotionCode.mockRejectedValue(new Error('coupon missing'));
    const { service, updateReturning } = buildService(pending);

    await expect(service.decideApplication('app_1', 'approved')).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
    expect(mockSend).not.toHaveBeenCalled();
    expect(updateReturning).not.toHaveBeenCalled();
  });

  it('does not create a grant code for a rejection', async () => {
    const { service } = buildService(pending);

    await service.decideApplication('app_1', 'rejected');

    expect(mockCreatePromotionCode).not.toHaveBeenCalled();
  });

  it('does not email again when the same decision is already stored', async () => {
    const { service, updateReturning } = buildService({ ...pending, status: 'approved' });

    await service.decideApplication('app_1', 'approved');

    expect(mockSend).not.toHaveBeenCalled();
    expect(updateReturning).not.toHaveBeenCalled();
  });

  it.each([
    ['approved', 'rejected'],
    ['rejected', 'approved'],
  ] as const)('refuses to change a %s application to %s', async (stored, decision) => {
    const { service, updateReturning } = buildService({ ...pending, status: stored });

    await expect(service.decideApplication('app_1', decision)).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(mockCreatePromotionCode).not.toHaveBeenCalled();
    expect(mockSend).not.toHaveBeenCalled();
    expect(updateReturning).not.toHaveBeenCalled();
  });

  it('refuses when another decision landed first', async () => {
    const { service, updateReturning } = buildService(pending);
    updateReturning.mockResolvedValue([]);

    await expect(service.decideApplication('app_1', 'rejected')).rejects.toBeInstanceOf(
      ConflictException,
    );
  });

  it('leaves the application pending when the decision email fails', async () => {
    mockSend.mockRejectedValue(new Error('blocked'));
    const { service, updateReturning } = buildService(pending);

    await expect(service.decideApplication('app_1', 'rejected')).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
    expect(updateReturning).not.toHaveBeenCalled();
  });

  it('rejects an unknown application', async () => {
    const { service } = buildService(undefined);

    await expect(service.decideApplication('missing', 'approved')).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(mockSend).not.toHaveBeenCalled();
  });
});

describe('grantPromotionCode', () => {
  it('builds a readable code from the company name', () => {
    expect(grantPromotionCode('Analytical Engines, Inc.', '1A2B3C')).toBe('ANALYTICALEN-1A2B3C');
    expect(grantPromotionCode('Moonlist', '9F00AA')).toBe('MOONLIST-9F00AA');
  });

  it('falls back when the company name has no letters or digits', () => {
    expect(grantPromotionCode('!!!', '9F00AA')).toBe('STARTUP-9F00AA');
  });
});

describe('StartupGrantsService claims', () => {
  const token = 'claim-token-claim-token-claim-token';
  const approved = {
    id: 'app_1',
    company: 'Analytical Engines',
    status: 'approved',
    promotionCodeId: 'promo_1',
    claimTokenHash: hashClaimToken(token),
    claimExpiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
    claimedOrganizationId: null as string | null,
  };

  function buildService(selects: unknown[][], claimed: unknown[] = [{ id: 'app_1' }]) {
    const select = jest.fn();
    for (const rows of selects) {
      select.mockImplementationOnce(() => ({
        from: () => ({ where: () => ({ limit: jest.fn().mockResolvedValue(rows) }) }),
      }));
    }
    const updateSet = jest.fn(() => ({
      where: () => ({ returning: jest.fn().mockResolvedValue(claimed) }),
    }));
    const billing = { applyStartupGrantToSubscription: jest.fn().mockResolvedValue(false) };

    return {
      service: new StartupGrantsService(
        { db: { select, update: jest.fn(() => ({ set: updateSet })) } } as unknown as DrizzleService,
        { get: () => undefined } as unknown as ConfigService,
        billing as unknown as BillingService,
        { send: mockSend, isConfigured: () => true } as unknown as MailerService,
      ),
      updateSet,
      billing,
    };
  }

  it('attaches the grant to the workspace and applies it to billing', async () => {
    const { service, updateSet, billing } = buildService([[approved], []]);

    await expect(service.claimGrant('user_1', 'org_1', token)).resolves.toEqual({
      company: 'Analytical Engines',
      appliedToSubscription: false,
    });
    expect(updateSet).toHaveBeenCalledWith(
      expect.objectContaining({ claimedOrganizationId: 'org_1', claimedByUserId: 'user_1' }),
    );
    expect(billing.applyStartupGrantToSubscription).toHaveBeenCalledWith('org_1');
  });

  it('succeeds again for the workspace that already claimed it', async () => {
    const { service, updateSet } = buildService([[{ ...approved, claimedOrganizationId: 'org_1' }]]);

    await service.claimGrant('user_1', 'org_1', token);

    expect(updateSet).not.toHaveBeenCalled();
  });

  it('rejects an unknown link', async () => {
    const { service } = buildService([[]]);

    await expect(service.claimGrant('user_1', 'org_1', token)).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('rejects a grant another workspace already claimed', async () => {
    const { service } = buildService([[{ ...approved, claimedOrganizationId: 'org_2' }]]);

    await expect(service.claimGrant('user_1', 'org_1', token)).rejects.toBeInstanceOf(
      ConflictException,
    );
  });

  it('rejects an expired link', async () => {
    const { service } = buildService([[{ ...approved, claimExpiresAt: new Date(Date.now() - 1000) }]]);

    await expect(service.claimGrant('user_1', 'org_1', token)).rejects.toBeInstanceOf(GoneException);
  });

  it('rejects a second grant for the same workspace', async () => {
    const { service } = buildService([[approved], [{ id: 'app_2' }]]);

    await expect(service.claimGrant('user_1', 'org_1', token)).rejects.toBeInstanceOf(
      ConflictException,
    );
  });

  it('rejects a claim that lost a race to another workspace', async () => {
    const { service } = buildService([[approved], []], []);

    await expect(service.claimGrant('user_1', 'org_1', token)).rejects.toBeInstanceOf(
      ConflictException,
    );
  });
});
