import { Test, TestingModule } from '@nestjs/testing';
import type { Request, Response } from 'express';
import { AuthController } from './auth.controller';
import { ConfigService } from '@/config/config.service';
import { DrizzleService } from '@/database/drizzle.service';
import { JITProvisioningService } from '@/session/services/jit-provisioning.service';
import { OnboardingService } from '@/onboarding/onboarding.service';

function createJwt(payload: Record<string, unknown>): string {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${header}.${body}.signature`;
}

describe('AuthController (desktop org assignment)', () => {
  let controller: AuthController;

  const configServiceMock = {
    get: jest.fn((key: string) => {
      if (key === 'WORKOS_API_KEY') return 'test-api-key';
      if (key === 'WORKOS_CLIENT_ID') return 'test-client-id';
      if (key === 'APP_URL') return 'http://localhost:8080';
      return '';
    }),
  };

  const onboardingServiceMock = {
    tryAddUserToOrgByDomain: jest.fn(),
  };

  const jitProvisioningMock = {
    provisionUser: jest.fn(),
    resolveUserId: jest.fn(),
  };

  beforeEach(async () => {
    jest.clearAllMocks();

    const module: TestingModule = await Test.createTestingModule({
      controllers: [AuthController],
      providers: [
        { provide: ConfigService, useValue: configServiceMock },
        { provide: DrizzleService, useValue: { db: {} } },
        { provide: JITProvisioningService, useValue: jitProvisioningMock },
        { provide: OnboardingService, useValue: onboardingServiceMock },
      ],
    }).compile();

    controller = module.get<AuthController>(AuthController);
    (controller as unknown as { workos: unknown }).workos = {
      userManagement: {
        listOrganizationMemberships: jest.fn(),
      },
    };
  });

  it('re-authenticates with organization_id when domain auto-join adds org after token issuance', async () => {
    const accessToken = createJwt({ sub: 'workos-user-1' });
    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        access_token: accessToken,
        user: {
          id: 'workos-user-1',
          email: 'teammate@acme.com',
          first_name: 'Teammate',
          last_name: 'One',
        },
      }),
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    const membershipsApiMock = {
      autoPagination: jest.fn().mockResolvedValue([]),
    };
    const listMembershipsMock = jest.fn().mockResolvedValue(membershipsApiMock);
    (
      controller as unknown as {
        workos: { userManagement: { listOrganizationMemberships: jest.Mock } };
      }
    ).workos.userManagement.listOrganizationMemberships = listMembershipsMock;

    onboardingServiceMock.tryAddUserToOrgByDomain.mockResolvedValue({
      organizationId: 'org-domain-acme',
      organizationName: 'Acme',
    });

    const request = {
      query: { code: 'desktop-auth-code' },
    } as unknown as Request;

    const redirectMock = jest.fn();
    const response = {
      redirect: redirectMock,
    } as unknown as Response;

    await controller.desktopCallback(request, response);

    expect(onboardingServiceMock.tryAddUserToOrgByDomain).toHaveBeenCalledWith('workos-user-1', {
      email: 'teammate@acme.com',
      name: 'Teammate One',
      image: null,
    });
    expect(redirectMock).toHaveBeenCalledWith(
      'http://localhost:8080/api/auth/desktop/login?organization_id=org-domain-acme',
    );
  });

  it('keeps existing memberships as source of truth and skips domain auto-join', async () => {
    const accessToken = createJwt({ sub: 'workos-user-2', org_id: 'org-existing' });
    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        access_token: accessToken,
        user: {
          id: 'workos-user-2',
          email: 'user@acme.com',
          first_name: 'Existing',
          last_name: 'Member',
        },
      }),
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    const membershipsApiMock = {
      autoPagination: jest
        .fn()
        .mockResolvedValue([{ organizationId: 'org-existing', organizationName: 'Existing Org' }]),
    };
    const listMembershipsMock = jest.fn().mockResolvedValue(membershipsApiMock);
    (
      controller as unknown as {
        workos: { userManagement: { listOrganizationMemberships: jest.Mock } };
      }
    ).workos.userManagement.listOrganizationMemberships = listMembershipsMock;

    const controllerWithPrivateMethods = controller as unknown as {
      checkOnboardingStatus: (
        userId: string,
        organizationId: string | null,
        userInfo?: { email: string; name: string | null; image: string | null },
      ) => Promise<{ needsOnboarding: boolean; needsPersonalOnboarding: boolean }>;
    };
    const checkOnboardingStatusMock = jest
      .spyOn(controllerWithPrivateMethods, 'checkOnboardingStatus')
      .mockResolvedValue({ needsOnboarding: false, needsPersonalOnboarding: false });

    const request = {
      query: { code: 'desktop-auth-code' },
    } as unknown as Request;

    const redirectMock = jest.fn();
    const response = {
      redirect: redirectMock,
    } as unknown as Response;

    await controller.desktopCallback(request, response);

    expect(onboardingServiceMock.tryAddUserToOrgByDomain).not.toHaveBeenCalled();
    expect(checkOnboardingStatusMock).toHaveBeenCalledWith(
      'workos-user-2',
      'org-existing',
      expect.objectContaining({ email: 'user@acme.com' }),
    );
    expect(redirectMock).toHaveBeenCalledTimes(1);
    expect(redirectMock.mock.calls[0][0]).toContain('collabute://auth/callback?token=');
  });
});
