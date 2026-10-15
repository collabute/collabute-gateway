import { Test, TestingModule } from '@nestjs/testing';
import { OnboardingService } from './onboarding.service';
import { DrizzleService } from '@/database/drizzle.service';
import { ConfigService } from '@/core/config/config.service';
import { UserActionService } from '@/intelligence/context-graph/services/user-action.service';
import { JITProvisioningService } from '@/identity/session/services/jit-provisioning.service';
import { ReferralService } from '@/commerce/referral/referral.service';
import { AffiliatesService } from '@/commerce/affiliates/affiliates.service';
import { PosthogAnalyticsService } from '@/intelligence/ai';
import { EmailDomainService } from '@/identity/auth/email-domain.service';
import { ResendAudienceService } from '@/integrations/resend/resend-audience.service';

describe('OnboardingService (domain org reuse)', () => {
  let service: OnboardingService;

  const whereMock = jest.fn();
  const setMock = jest.fn(() => ({ where: whereMock }));
  const updateMock = jest.fn(() => ({ set: setMock }));

  const drizzleServiceMock = {
    db: {
      update: updateMock,
      insert: jest.fn(() => ({ values: jest.fn() })),
      select: jest.fn(),
    },
  };

  const jitProvisioningMock = {
    provisionUser: jest.fn(),
    resolveUserId: jest.fn(),
  };

  beforeEach(async () => {
    jest.clearAllMocks();
    whereMock.mockResolvedValue(undefined);

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        OnboardingService,
        { provide: DrizzleService, useValue: drizzleServiceMock },
        {
          provide: ConfigService,
          useValue: {
            get: jest.fn((key: string) => {
              if (key === 'WORKOS_API_KEY') return 'test-api-key';
              if (key === 'BLOCKED_EMAIL_DOMAINS') return 'gmail.com,googlemail.com';
              return '';
            }),
          },
        },
        { provide: UserActionService, useValue: {} },
        { provide: JITProvisioningService, useValue: jitProvisioningMock },
        { provide: ReferralService, useValue: {} },
        { provide: AffiliatesService, useValue: { attributeSignup: jest.fn() } },
        { provide: PosthogAnalyticsService, useValue: { capture: jest.fn() } },
        { provide: ResendAudienceService, useValue: { syncUser: jest.fn() } },
        EmailDomainService,
      ],
    }).compile();

    service = module.get<OnboardingService>(OnboardingService);
    (service as unknown as { workos: unknown }).workos = {
      userManagement: {
        listOrganizationMemberships: jest.fn(),
      },
    };
  });

  it('skipOnboarding reuses matched organization and does not create a default org', async () => {
    jitProvisioningMock.provisionUser.mockResolvedValue({ id: 'local-user-1' });
    const domainMatchSpy = jest
      .spyOn(service, 'tryAddUserToOrgByDomain')
      .mockResolvedValue({ organizationId: 'org-domain-acme', organizationName: 'Acme' });
    const serviceWithPrivateMethods = service as unknown as {
      createOrganizationForUser: (
        workosUserId: string,
        resolvedUserId: string,
        companyName: string,
        creatorEmail: string,
      ) => Promise<string>;
    };
    const createOrgSpy = jest.spyOn(serviceWithPrivateMethods, 'createOrganizationForUser');

    const result = await service.skipOnboarding('workos-user-1', null, {
      email: 'teammate@acme.com',
      name: 'Teammate One',
      image: null,
    });

    expect(result).toEqual({ success: true });
    expect(domainMatchSpy).toHaveBeenCalledWith('workos-user-1', {
      email: 'teammate@acme.com',
      name: 'Teammate One',
      image: null,
    });
    expect(createOrgSpy).not.toHaveBeenCalled();
    expect(updateMock).toHaveBeenCalledTimes(1);
  });

  it('tryAddUserToOrgByDomain keeps existing membership assignment', async () => {
    const membershipsApiMock = {
      autoPagination: jest
        .fn()
        .mockResolvedValue([{ organizationId: 'org-existing', organizationName: 'Existing Org' }]),
    };
    const listMembershipsMock = jest.fn().mockResolvedValue(membershipsApiMock);
    (
      service as unknown as {
        workos: { userManagement: { listOrganizationMemberships: jest.Mock } };
      }
    ).workos.userManagement.listOrganizationMemberships = listMembershipsMock;

    const serviceWithFindMethod = service as unknown as {
      findOrganizationByDomain: (domain: string) => Promise<string | null>;
    };
    const findOrganizationByDomainSpy = jest.spyOn(
      serviceWithFindMethod,
      'findOrganizationByDomain',
    );

    const result = await service.tryAddUserToOrgByDomain('workos-user-2', {
      email: 'member@gmail.com',
      name: 'Existing Member',
      image: null,
    });

    expect(result).toEqual({
      organizationId: 'org-existing',
      organizationName: 'Existing Org',
    });
    expect(jitProvisioningMock.provisionUser).not.toHaveBeenCalled();
    expect(findOrganizationByDomainSpy).not.toHaveBeenCalled();
  });

  it('tryAddUserToOrgByDomain ignores blocked public email domains', async () => {
    const membershipsApiMock = {
      autoPagination: jest.fn().mockResolvedValue([]),
    };
    const listMembershipsMock = jest.fn().mockResolvedValue(membershipsApiMock);
    (
      service as unknown as {
        workos: { userManagement: { listOrganizationMemberships: jest.Mock } };
      }
    ).workos.userManagement.listOrganizationMemberships = listMembershipsMock;

    const serviceWithFindMethod = service as unknown as {
      findOrganizationByDomain: (domain: string) => Promise<string | null>;
    };
    const findOrganizationByDomainSpy = jest.spyOn(
      serviceWithFindMethod,
      'findOrganizationByDomain',
    );

    const result = await service.tryAddUserToOrgByDomain('workos-user-3', {
      email: 'person@gmail.com',
      name: 'Personal User',
      image: null,
    });

    expect(result).toBeNull();
    expect(jitProvisioningMock.provisionUser).not.toHaveBeenCalled();
    expect(findOrganizationByDomainSpy).not.toHaveBeenCalled();
  });
});
