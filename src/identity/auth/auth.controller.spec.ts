import { BadRequestException } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import type { Request, Response } from 'express';
import { AuthController } from './auth.controller';
import { ConfigService } from '@/core/config/config.service';
import { DrizzleService } from '@/database/drizzle.service';
import { JITProvisioningService } from '@/identity/session/services/jit-provisioning.service';
import { OnboardingService } from '@/identity/onboarding/onboarding.service';
import { SESSION_VALIDATOR } from '@/identity/session/interfaces/session-validator.interface';
import { createHash, createHmac } from 'node:crypto';

function createJwt(payload: Record<string, unknown>): string {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${header}.${body}.signature`;
}

const TEST_CODE_CHALLENGE = 'A'.repeat(43);
const TEST_CLIENT_STATE = 's'.repeat(32);

function encodeState(payload: Record<string, unknown>): string {
  return signedState(payload);
}

function encodeLoginState(payload: Record<string, unknown>): string {
  return signedState(payload);
}

function signedState(payload: Record<string, unknown>): string {
  const stateMac = createHmac('sha256', '').update(JSON.stringify(payload)).digest('base64url');
  return Buffer.from(JSON.stringify({ ...payload, state_mac: stateMac })).toString('base64url');
}

const validMobileChallenge = 'a'.repeat(43);
const validMobileState = 'b'.repeat(22);

function createSelectChain(result: unknown[] = []) {
  return {
    from: jest.fn().mockReturnThis(),
    innerJoin: jest.fn().mockReturnThis(),
    leftJoin: jest.fn().mockReturnThis(),
    where: jest.fn().mockReturnThis(),
    limit: jest.fn().mockResolvedValue(result),
  };
}

describe('AuthController (desktop org assignment)', () => {
  let controller: AuthController;
  let dbMock: {
    insert: jest.Mock;
    select: jest.Mock;
    delete: jest.Mock;
    update: jest.Mock;
  };

  const configServiceMock = {
    get: jest.fn((key: string) => {
      if (key === 'WORKOS_API_KEY') return 'test-api-key';
      if (key === 'WORKOS_CLIENT_ID') return 'test-client-id';
      if (key === 'APP_URL') return 'http://localhost:8080';
      if (key === 'LANDING_URL') return 'https://collabute.ai';
      return '';
    }),
    isProduction: false,
  };

  const onboardingServiceMock = {
    tryAddUserToOrgByDomain: jest.fn(),
  };

  const jitProvisioningMock = {
    provisionUser: jest.fn(),
    resolveUserId: jest.fn(),
  };

  const sessionValidatorMock = {
    validateSession: jest.fn(),
    getVerifiedSessionId: jest.fn(),
    getVerifiedSessionMetadata: jest.fn(),
  };

  beforeEach(async () => {
    jest.clearAllMocks();
    sessionValidatorMock.getVerifiedSessionId.mockResolvedValue(null);
    sessionValidatorMock.getVerifiedSessionMetadata.mockResolvedValue(null);
    jitProvisioningMock.resolveUserId.mockResolvedValue(null);
    jitProvisioningMock.provisionUser.mockImplementation(
      async (
        userId: string,
        email: string,
        name: string | null,
        _image: string | null,
        organizationId?: string,
      ) => ({
        id: userId,
        email,
        name,
        organizationId: organizationId ?? null,
        membership: null,
      }),
    );
    dbMock = {
      insert: jest.fn().mockReturnValue({ values: jest.fn().mockResolvedValue(undefined) }),
      select: jest.fn(() => createSelectChain()),
      delete: jest.fn(),
      update: jest.fn(),
    };

    const module: TestingModule = await Test.createTestingModule({
      controllers: [AuthController],
      providers: [
        { provide: ConfigService, useValue: configServiceMock },
        { provide: DrizzleService, useValue: { db: dbMock } },
        { provide: JITProvisioningService, useValue: jitProvisioningMock },
        { provide: OnboardingService, useValue: onboardingServiceMock },
        { provide: SESSION_VALIDATOR, useValue: sessionValidatorMock },
      ],
    }).compile();

    controller = module.get<AuthController>(AuthController);
    (controller as unknown as { workos: unknown }).workos = {
      userManagement: {
        getUser: jest.fn(),
        listOrganizationMemberships: jest.fn(),
        revokeSession: jest.fn().mockResolvedValue(undefined),
      },
    };
  });

  it('returns the same subscribed workspace selected by request session enrichment', async () => {
    const workos = (
      controller as unknown as {
        workos: {
          userManagement: {
            getUser: jest.Mock;
            listOrganizationMemberships: jest.Mock;
          };
        };
      }
    ).workos;
    workos.userManagement.getUser.mockResolvedValue({
      id: 'workos-user-1',
      email: 'user@example.com',
      firstName: 'Example',
      lastName: 'User',
      profilePictureUrl: null,
    });
    workos.userManagement.listOrganizationMemberships.mockResolvedValue({
      autoPagination: jest.fn().mockResolvedValue([
        { organizationId: 'org-free', organizationName: 'Free workspace' },
        { organizationId: 'org-paid', organizationName: 'Paid workspace from WorkOS' },
      ]),
    });
    jitProvisioningMock.resolveUserId.mockResolvedValue('local-user-1');
    dbMock.select.mockReturnValue(
      createSelectChain([
        {
          id: 'membership-free',
          organizationId: 'org-free',
          role: 'owner',
          createdAt: new Date('2025-01-01T00:00:00.000Z'),
          billingStatus: 'inactive',
          billingTier: 'free',
          organizationName: 'Free workspace',
        },
        {
          id: 'membership-paid',
          organizationId: 'org-paid',
          role: 'member',
          createdAt: new Date('2026-01-01T00:00:00.000Z'),
          billingStatus: 'active',
          billingTier: 'teams',
          organizationName: 'Paid workspace',
        },
      ]),
    );
    const preferred = await (
      controller as unknown as {
        resolvePreferredSessionOrganization: (
          userId: string,
          memberships: Array<{ organizationId: string; organizationName?: string | null }>,
        ) => Promise<{ organizationId: string; organizationName: string | null } | null>;
      }
    ).resolvePreferredSessionOrganization('workos-user-1', [
      { organizationId: 'org-free', organizationName: 'Free workspace' },
      { organizationId: 'org-paid', organizationName: 'Paid workspace from WorkOS' },
    ]);

    expect(preferred).toEqual({
      organizationId: 'org-paid',
      organizationName: 'Paid workspace',
    });
  });

  it('builds the dashboard session from the verified local session context', async () => {
    const resolveUser = jest.fn().mockResolvedValue({
      id: 'local-user-1',
      email: 'user@example.com',
      name: 'Example User',
      image: null,
      jobTitle: 'Engineer',
      emailVerified: true,
      createdAt: new Date(),
      updatedAt: new Date(),
      session: {
        id: 'session-1',
        userId: 'local-user-1',
        token: '',
        expiresAt: new Date(Date.now() + 60_000),
        createdAt: new Date(),
        updatedAt: new Date(),
        ipAddress: null,
        userAgent: null,
        activeOrganizationId: 'org-paid',
      },
      activeOrganizationId: 'org-paid',
      organizationName: 'Paid workspace',
      membership: {
        id: 'membership-paid',
        organizationId: 'org-paid',
        userId: 'local-user-1',
        role: 'member',
        createdAt: new Date(),
      },
      permissions: [],
      slackIdentity: null,
    });
    (controller as unknown as { sessionResolver: unknown }).sessionResolver = { resolveUser };
    const response = {
      status: jest.fn().mockReturnThis(),
      json: jest.fn(),
    } as unknown as Response;

    await controller.getSession(
      {
        headers: { authorization: 'Bearer verified-workos-token' },
      } as unknown as Request,
      response,
    );

    expect(resolveUser).toHaveBeenCalledWith('verified-workos-token');
    expect(response.json).toHaveBeenCalledWith(
      expect.objectContaining({
        user: expect.objectContaining({
          id: 'local-user-1',
          organizationId: 'org-paid',
          organizationName: 'Paid workspace',
        }),
      }),
    );
    const workos = (controller as unknown as { workos: { userManagement: { getUser: jest.Mock } } }).workos;
    expect(workos.userManagement.getUser).not.toHaveBeenCalled();
  });

  it('returns the active organization logo in session user info', async () => {
    jest
      .spyOn(
        controller as unknown as {
          checkOnboardingStatus: () => Promise<{
            needsOnboarding: boolean;
            needsPersonalOnboarding: boolean;
          }>;
        },
        'checkOnboardingStatus',
      )
      .mockResolvedValue({
        needsOnboarding: false,
        needsPersonalOnboarding: false,
      });
    dbMock.select.mockReturnValue(
      createSelectChain([
        {
          role: 'owner',
          timezone: 'UTC',
          jobTitle: 'Founder',
          organizationLogoUrl: 'https://assets.example.com/acme.png',
        },
      ]),
    );

    const result = await (
      controller as unknown as {
        buildSessionUserInfo: (input: Record<string, unknown>) => Promise<{
          organizationLogoUrl: string | null;
        }>;
      }
    ).buildSessionUserInfo({
      workosUserId: 'workos-user-1',
      email: 'owner@example.com',
      name: 'Owner',
      image: null,
      organizationId: 'org-acme',
      organizationName: 'Acme',
      logContext: 'test',
    });

    expect(result.organizationLogoUrl).toBe('https://assets.example.com/acme.png');
  });

  it('returns the active organization logo in session user info', async () => {
    jest
      .spyOn(
        controller as unknown as {
          checkOnboardingStatus: () => Promise<{
            needsOnboarding: boolean;
            needsPersonalOnboarding: boolean;
          }>;
        },
        'checkOnboardingStatus',
      )
      .mockResolvedValue({
        needsOnboarding: false,
        needsPersonalOnboarding: false,
      });
    dbMock.select.mockReturnValue(
      createSelectChain([
        {
          role: 'owner',
          timezone: 'UTC',
          jobTitle: 'Founder',
          organizationLogoUrl: 'https://assets.example.com/acme.png',
        },
      ]),
    );

    const result = await (
      controller as unknown as {
        buildSessionUserInfo: (input: Record<string, unknown>) => Promise<{
          organizationLogoUrl: string | null;
        }>;
      }
    ).buildSessionUserInfo({
      workosUserId: 'workos-user-1',
      email: 'owner@example.com',
      name: 'Owner',
      image: null,
      organizationId: 'org-acme',
      organizationName: 'Acme',
      logContext: 'test',
    });

    expect(result.organizationLogoUrl).toBe('https://assets.example.com/acme.png');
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
      query: {
        code: 'desktop-auth-code',
        state: encodeState({
          code_challenge: TEST_CODE_CHALLENGE,
          code_challenge_method: 'S256',
          desktop_state: TEST_CLIENT_STATE,
        }),
      },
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
    expect(redirectMock).toHaveBeenCalledTimes(1);
    const redirected = new URL(redirectMock.mock.calls[0][0] as string);
    expect(`${redirected.origin}${redirected.pathname}`).toBe(
      'http://localhost:8080/api/auth/desktop/login',
    );
    expect(redirected.searchParams.get('organization_id')).toBe('org-domain-acme');
    expect(redirected.searchParams.get('code_challenge')).toBe(TEST_CODE_CHALLENGE);
    expect(redirected.searchParams.get('code_challenge_method')).toBe('S256');
    expect(redirected.searchParams.get('state')).toBe(TEST_CLIENT_STATE);
  });

  it('maps /api/auth/login redirect param to web login return_to', async () => {
    const request = {
      query: { redirect: 'https://collabute.ai/share/abc123' },
    } as unknown as Request;

    const redirectMock = jest.fn();
    const response = {
      redirect: redirectMock,
    } as unknown as Response;

    await controller.login(request, response);

    expect(redirectMock).toHaveBeenCalledWith(
      '/api/auth/web/login?return_to=https%3A%2F%2Fcollabute.ai%2Fshare%2Fabc123',
    );
  });

  it('recovers a bare WorkOS-initiated desktop login through the web sign-in flow', async () => {
    const request = { query: {} } as unknown as Request;
    const response = {
      redirect: jest.fn(),
      status: jest.fn().mockReturnThis(),
      json: jest.fn(),
    } as unknown as Response;

    await controller.desktopLogin(request, response);

    expect(response.redirect).toHaveBeenCalledWith('https://collabute.ai/login');
    expect(response.status).not.toHaveBeenCalled();
  });

  it('forwards prompt=login to WorkOS so add-account can force a fresh identity', async () => {
    const request = {
      query: {
        code_challenge: TEST_CODE_CHALLENGE,
        code_challenge_method: 'S256',
        state: TEST_CLIENT_STATE,
        prompt: 'login',
      },
    } as unknown as Request;
    const redirectMock = jest.fn();
    const response = { redirect: redirectMock } as unknown as Response;

    await controller.desktopLogin(request, response);

    expect(redirectMock).toHaveBeenCalledTimes(1);
    const redirected = new URL(redirectMock.mock.calls[0][0] as string);
    expect(redirected.origin + redirected.pathname).toBe(
      'https://api.workos.com/user_management/authorize',
    );
    expect(redirected.searchParams.get('prompt')).toBe('login');
  });

  it('ignores unsupported WorkOS prompt values on desktop login', async () => {
    const request = {
      query: {
        code_challenge: TEST_CODE_CHALLENGE,
        code_challenge_method: 'S256',
        state: TEST_CLIENT_STATE,
        prompt: 'consent',
      },
    } as unknown as Request;
    const redirectMock = jest.fn();
    const response = { redirect: redirectMock } as unknown as Response;

    await controller.desktopLogin(request, response);

    const redirected = new URL(redirectMock.mock.calls[0][0] as string);
    expect(redirected.searchParams.get('prompt')).toBeNull();
  });

  it('still rejects partial desktop PKCE input instead of treating it as a web login', async () => {
    const request = {
      query: { state: TEST_CLIENT_STATE },
    } as unknown as Request;
    const response = {
      redirect: jest.fn(),
      status: jest.fn().mockReturnThis(),
      json: jest.fn(),
    } as unknown as Response;

    await controller.desktopLogin(request, response);

    expect(response.redirect).not.toHaveBeenCalled();
    expect(response.status).toHaveBeenCalledWith(400);
    expect(response.json).toHaveBeenCalledWith({
      error: 'Bad Request',
      message: 'code_challenge (S256) and state are required for desktop login',
    });
  });

  it('establishes trusted WEB capture provenance from the dashboard callback bearer', async () => {
    const establishFromVerifiedCallback = jest.fn().mockResolvedValue(undefined);
    const invalidate = jest.fn();
    (controller as unknown as { captureProvenance: unknown }).captureProvenance = {
      establishFromVerifiedCallback,
    };
    (controller as unknown as { sessionResolver: unknown }).sessionResolver = { invalidate };
    const response = {
      status: jest.fn().mockReturnThis(),
      send: jest.fn(),
      json: jest.fn(),
    } as unknown as Response;

    await controller.establishWebCaptureProvenance(
      { headers: { authorization: 'Bearer fresh-workos-token' } } as unknown as Request,
      response,
    );

    expect(establishFromVerifiedCallback).toHaveBeenCalledWith({
      accessToken: 'fresh-workos-token',
      surface: 'WEB',
    });
    expect(invalidate).toHaveBeenCalledWith('fresh-workos-token');
    expect(response.status).toHaveBeenCalledWith(204);
    expect(response.send).toHaveBeenCalledWith();
  });

  it('refuses a capture provenance bootstrap without a bearer token', async () => {
    const response = {
      status: jest.fn().mockReturnThis(),
      send: jest.fn(),
      json: jest.fn(),
    } as unknown as Response;

    await controller.establishWebCaptureProvenance({ headers: {} } as unknown as Request, response);

    expect(response.status).toHaveBeenCalledWith(401);
    expect(response.json).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'AUTHENTICATION_REQUIRED' }),
    );
  });

  it('fails closed when the gateway cannot establish trusted capture provenance', async () => {
    (controller as unknown as { captureProvenance: unknown }).captureProvenance = {
      establishFromVerifiedCallback: jest.fn().mockRejectedValue(new Error('invalid session')),
    };
    const response = {
      status: jest.fn().mockReturnThis(),
      send: jest.fn(),
      json: jest.fn(),
    } as unknown as Response;

    await controller.establishWebCaptureProvenance(
      { headers: { authorization: 'Bearer rejected-token' } } as unknown as Request,
      response,
    );

    expect(response.status).toHaveBeenCalledWith(403);
    expect(response.json).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'CAPTURE_PROVENANCE_REJECTED' }),
    );
  });

  it('sets wos-session cookie and redirects back to return_to during browser callback flow', async () => {
    const accessToken = createJwt({ sub: 'workos-user-3', org_id: 'org-web' });
    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        access_token: accessToken,
        user: {
          id: 'workos-user-3',
          email: 'web@acme.com',
          first_name: 'Web',
          last_name: 'User',
        },
      }),
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    const membershipsApiMock = {
      autoPagination: jest
        .fn()
        .mockResolvedValue([{ organizationId: 'org-web', organizationName: 'Web Org' }]),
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
      ) => Promise<{
        needsOnboarding: boolean;
        needsPersonalOnboarding: boolean;
      }>;
    };
    jest.spyOn(controllerWithPrivateMethods, 'checkOnboardingStatus').mockResolvedValue({
      needsOnboarding: false,
      needsPersonalOnboarding: false,
    });

    const state = encodeState({
      return_to: '/api/mcp/oauth/authorize?client_id=abc',
    });

    const request = {
      query: { code: 'desktop-auth-code', state },
      headers: {},
      get: jest.fn((name: string) =>
        name.toLowerCase() === 'host' ? 'localhost:8080' : undefined,
      ),
      protocol: 'http',
    } as unknown as Request;

    const redirectMock = jest.fn();
    const cookieMock = jest.fn();
    const response = {
      redirect: redirectMock,
      cookie: cookieMock,
    } as unknown as Response;

    await controller.desktopCallback(request, response);

    expect(cookieMock).toHaveBeenCalledWith(
      'wos-session',
      accessToken,
      expect.objectContaining({
        httpOnly: true,
        sameSite: 'lax',
      }),
    );
    expect(redirectMock).toHaveBeenCalledWith('/api/mcp/oauth/authorize?client_id=abc');
  });

  it('keeps existing memberships as source of truth and skips domain auto-join', async () => {
    const accessToken = createJwt({
      sub: 'workos-user-2',
      org_id: 'org-existing',
    });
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
      ) => Promise<{
        needsOnboarding: boolean;
        needsPersonalOnboarding: boolean;
      }>;
    };
    const checkOnboardingStatusMock = jest
      .spyOn(controllerWithPrivateMethods, 'checkOnboardingStatus')
      .mockResolvedValue({
        needsOnboarding: false,
        needsPersonalOnboarding: false,
      });

    const request = {
      query: {
        code: 'desktop-auth-code',
        state: encodeState({
          code_challenge: TEST_CODE_CHALLENGE,
          code_challenge_method: 'S256',
          desktop_state: TEST_CLIENT_STATE,
        }),
      },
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
    expect(redirectMock.mock.calls[0][0]).toContain('collabute://auth/callback?exchange_code=');
    expect(redirectMock.mock.calls[0][0]).toContain(`state=${TEST_CLIENT_STATE}`);
  });

  it('stages desktop auth with the internal user id and briefing profile from the resolved user', async () => {
    (controller as unknown as { captureProvenance: unknown }).captureProvenance = {
      establishFromVerifiedCallback: jest.fn().mockRejectedValue(new Error('database unavailable')),
    };
    const accessToken = createJwt({
      sub: 'workos-user-cto',
      org_id: 'org-existing',
    });
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        access_token: accessToken,
        refresh_token: 'refresh-token',
        user: {
          id: 'workos-user-cto',
          email: 'cto@acme.com',
          first_name: 'Tech',
          last_name: 'Lead',
        },
      }),
    }) as unknown as typeof fetch;

    (
      controller as unknown as {
        workos: { userManagement: { listOrganizationMemberships: jest.Mock } };
      }
    ).workos.userManagement.listOrganizationMemberships = jest.fn().mockResolvedValue({
      autoPagination: jest
        .fn()
        .mockResolvedValue([{ organizationId: 'org-existing', organizationName: 'Existing Org' }]),
    });

    jitProvisioningMock.provisionUser.mockResolvedValue({
      id: 'local-user-cto',
      email: 'cto@acme.com',
      name: 'Tech Lead',
      organizationId: 'org-existing',
      membership: null,
    });

    const checkOnboardingStatusMock = jest
      .spyOn(
        controller as unknown as {
          checkOnboardingStatus: (
            userId: string,
            organizationId: string | null,
            userInfo?: {
              email: string;
              name: string | null;
              image: string | null;
            },
          ) => Promise<{
            needsOnboarding: boolean;
            needsPersonalOnboarding: boolean;
          }>;
        },
        'checkOnboardingStatus',
      )
      .mockResolvedValue({
        needsOnboarding: false,
        needsPersonalOnboarding: false,
      });

    dbMock.select.mockReturnValue(
      createSelectChain([
        {
          role: 'member',
          timezone: 'Asia/Dubai',
          jobTitle: 'CTO',
        },
      ]),
    );

    const insertValuesMock = jest.fn().mockResolvedValue(undefined);
    dbMock.insert.mockReturnValue({ values: insertValuesMock });

    const request = {
      query: {
        code: 'desktop-auth-code',
        state: encodeState({
          code_challenge: TEST_CODE_CHALLENGE,
          code_challenge_method: 'S256',
          desktop_state: TEST_CLIENT_STATE,
          installation_id_sha256: 'a'.repeat(64),
        }),
      },
    } as unknown as Request;

    const redirect = jest.fn();
    await controller.desktopCallback(request, { redirect } as unknown as Response);

    expect(checkOnboardingStatusMock).toHaveBeenCalledWith(
      'local-user-cto',
      'org-existing',
      expect.objectContaining({ email: 'cto@acme.com' }),
    );
    expect(insertValuesMock).toHaveBeenCalledWith(
      expect.objectContaining({
        userPayload: expect.any(String),
      }),
    );
    const stagedPayload = JSON.parse(insertValuesMock.mock.calls[0][0].userPayload);
    expect(stagedPayload).toEqual(
      expect.objectContaining({
        id: 'local-user-cto',
        email: 'cto@acme.com',
        organizationId: 'org-existing',
        role: 'member',
        jobTitle: 'CTO',
        briefingProfile: 'cto',
        timezone: 'Asia/Dubai',
        captureCapability: {
          trusted: false,
          setupUnavailable: true,
          setupRetry: true,
        },
      }),
    );
    expect(redirect.mock.calls[0][0]).toContain('capture_setup_unavailable=true');
    expect(redirect.mock.calls[0][0]).toContain('capture_setup_retry=true');
  });

  it('mobile login redirects to WorkOS with /api/auth/mobile/callback redirect_uri', async () => {
    const request = {
      query: {
        code_challenge: validMobileChallenge,
        code_challenge_method: 'S256',
        state: validMobileState,
      },
    } as unknown as Request;
    const redirectMock = jest.fn();
    const response = { redirect: redirectMock } as unknown as Response;

    await controller.mobileLogin(request, response);

    expect(redirectMock).toHaveBeenCalledTimes(1);
    const redirected = redirectMock.mock.calls[0][0] as string;
    expect(redirected).toContain('api.workos.com/user_management/authorize');
    expect(redirected).toContain('redirect_uri=');
    expect(redirected).toContain(
      encodeURIComponent('http://localhost:8080/api/auth/mobile/callback'),
    );
    expect(redirected).toContain('client_id=test-client-id');
    expect(redirected).toContain('state=');
  });

  it('mobile callback stages an exchange code and redirects to collabute-mobile:// scheme on success', async () => {
    const accessToken = createJwt({ sub: 'workos-user-m1', org_id: 'org-m1' });
    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        access_token: accessToken,
        refresh_token: 'r-token',
        user: {
          id: 'workos-user-m1',
          email: 'mobile@acme.com',
          first_name: 'Mobile',
          last_name: 'User',
        },
      }),
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    const membershipsApiMock = {
      autoPagination: jest
        .fn()
        .mockResolvedValue([{ organizationId: 'org-m1', organizationName: 'Mobile Org' }]),
    };
    (
      controller as unknown as {
        workos: { userManagement: { listOrganizationMemberships: jest.Mock } };
      }
    ).workos.userManagement.listOrganizationMemberships = jest
      .fn()
      .mockResolvedValue(membershipsApiMock);

    jest
      .spyOn(
        controller as unknown as {
          checkOnboardingStatus: (
            userId: string,
            organizationId: string | null,
            userInfo?: {
              email: string;
              name: string | null;
              image: string | null;
            },
          ) => Promise<{
            needsOnboarding: boolean;
            needsPersonalOnboarding: boolean;
          }>;
        },
        'checkOnboardingStatus',
      )
      .mockResolvedValue({
        needsOnboarding: false,
        needsPersonalOnboarding: false,
      });

    const insertValuesMock = jest.fn().mockResolvedValue(undefined);
    (
      controller as unknown as {
        drizzle: { db: { insert: jest.Mock } };
      }
    ).drizzle.db.insert = jest.fn().mockReturnValue({ values: insertValuesMock });

    const state = encodeLoginState({
      client: 'mobile',
      code_challenge: validMobileChallenge,
      code_challenge_method: 'S256',
      mobile_state: validMobileState,
    });
    const request = {
      query: { code: 'mobile-auth-code', state },
    } as unknown as Request;
    const redirectMock = jest.fn();
    const response = { redirect: redirectMock } as unknown as Response;

    await controller.mobileCallback(request, response);

    expect(redirectMock).toHaveBeenCalledTimes(1);
    const redirected = redirectMock.mock.calls[0][0] as string;
    expect(redirected).toMatch(/^collabute-mobile:\/\/auth\/callback\?exchange_code=/);
    expect(redirected).toContain(`state=${validMobileState}`);
    expect(insertValuesMock).toHaveBeenCalledWith(
      expect.objectContaining({
        codeChallenge: validMobileChallenge,
        codeChallengeMethod: 'S256',
        accessToken,
        refreshToken: 'r-token',
      }),
    );
  });

  it('mobile callback surfaces errors via collabute-mobile:// scheme', async () => {
    const request = {
      query: {
        error: 'access_denied',
        error_description: 'User cancelled',
        state: encodeLoginState({
          client: 'mobile',
          code_challenge: validMobileChallenge,
          code_challenge_method: 'S256',
          mobile_state: validMobileState,
        }),
      },
    } as unknown as Request;
    const redirectMock = jest.fn();
    const response = { redirect: redirectMock } as unknown as Response;

    await controller.mobileCallback(request, response);

    expect(redirectMock).toHaveBeenCalledTimes(1);
    const redirected = redirectMock.mock.calls[0][0] as string;
    expect(redirected).toMatch(/^collabute-mobile:\/\/auth\/callback\?error=access_denied/);
    expect(redirected).toContain('User%20cancelled');
  });

  it('mobile re-auth preserves mobile client kind', async () => {
    const accessToken = createJwt({ sub: 'workos-user-m2' });
    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        access_token: accessToken,
        user: {
          id: 'workos-user-m2',
          email: 'teammate@acme.com',
          first_name: 'T',
          last_name: 'One',
        },
      }),
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    (
      controller as unknown as {
        workos: { userManagement: { listOrganizationMemberships: jest.Mock } };
      }
    ).workos.userManagement.listOrganizationMemberships = jest
      .fn()
      .mockResolvedValue({ autoPagination: jest.fn().mockResolvedValue([]) });

    onboardingServiceMock.tryAddUserToOrgByDomain.mockResolvedValue({
      organizationId: 'org-domain-acme',
      organizationName: 'Acme',
    });

    const request = {
      query: {
        code: 'mobile-auth-code',
        state: encodeState({
          client: 'mobile',
          code_challenge: validMobileChallenge,
          code_challenge_method: 'S256',
          mobile_state: validMobileState,
        }),
      },
    } as unknown as Request;
    const redirectMock = jest.fn();
    const response = { redirect: redirectMock } as unknown as Response;

    await controller.mobileCallback(request, response);

    // Must re-prompt through mobile login with the original PKCE request.
    expect(redirectMock).toHaveBeenCalledTimes(1);
    const redirected = new URL(redirectMock.mock.calls[0][0] as string);
    expect(`${redirected.origin}${redirected.pathname}`).toBe(
      'http://localhost:8080/api/auth/mobile/login',
    );
    expect(redirected.searchParams.get('organization_id')).toBe('org-domain-acme');
    expect(redirected.searchParams.get('code_challenge')).toBe(validMobileChallenge);
    expect(redirected.searchParams.get('code_challenge_method')).toBe('S256');
    expect(redirected.searchParams.get('state')).toBe(validMobileState);
  });

  it('returns retryable status when WorkOS refresh is temporarily unavailable', async () => {
    global.fetch = jest.fn().mockResolvedValue({
      ok: false,
      status: 500,
      text: async () => 'upstream unavailable',
    }) as unknown as typeof fetch;

    const statusMock = jest.fn().mockReturnThis();
    const jsonMock = jest.fn();
    const response = {
      status: statusMock,
      json: jsonMock,
    } as unknown as Response;

    await controller.refreshToken({ refreshToken: 'refresh-token' }, response);

    expect(statusMock).toHaveBeenCalledWith(502);
    expect(jsonMock).toHaveBeenCalledWith({
      error: 'Refresh temporarily unavailable',
      message: 'Failed to refresh token; please retry',
    });
  });

  it('uses an unprefixed OAuth cookie for local HTTP and a Secure __Host cookie in production', async () => {
    const issue = jest.fn().mockResolvedValue({
      browserNonce: 'browser-nonce',
      oauth_nonce_sha256: 'a'.repeat(64),
      state_iat: Date.now(),
      state_exp: Date.now() + 300_000,
    });
    (controller as unknown as { oauthTransactions: unknown }).oauthTransactions = { issue };
    const request = {
      query: { return_to: 'https://collabute.ai/app' },
      headers: {},
      get: jest.fn(),
    } as unknown as Request;
    const local = { cookie: jest.fn(), redirect: jest.fn() } as unknown as Response;
    await controller.webLogin(request, local);
    expect(local.cookie).toHaveBeenCalledWith(
      'collabute-oauth',
      'browser-nonce',
      expect.objectContaining({ httpOnly: true, secure: false, sameSite: 'lax' }),
    );

    configServiceMock.isProduction = true;
    const production = { cookie: jest.fn(), redirect: jest.fn() } as unknown as Response;
    await controller.webLogin(request, production);
    expect(production.cookie).toHaveBeenCalledWith(
      '__Host-collabute-oauth',
      'browser-nonce',
      expect.objectContaining({ httpOnly: true, secure: true, sameSite: 'lax', path: '/' }),
    );
    configServiceMock.isProduction = false;
  });

  it('rejects a raw desktop installation id and detects installation hash state tampering', async () => {
    const request = {
      query: {
        code_challenge: TEST_CODE_CHALLENGE,
        code_challenge_method: 'S256',
        state: TEST_CLIENT_STATE,
        installation_id: 'raw_stable_installation_id',
      },
    } as unknown as Request;
    const response = {
      status: jest.fn().mockReturnThis(),
      json: jest.fn(),
    } as unknown as Response;
    await controller.desktopLogin(request, response);
    expect(response.status).toHaveBeenCalledWith(400);

    const helpers = controller as unknown as {
      encodeLoginState(value: Record<string, unknown>): string;
      decodeLoginState(value: string): Record<string, unknown> | null;
    };
    const encoded = helpers.encodeLoginState({ installation_id_sha256: 'a'.repeat(64) });
    const payload = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as Record<
      string,
      unknown
    >;
    payload.installation_id_sha256 = 'b'.repeat(64);
    expect(
      helpers.decodeLoginState(Buffer.from(JSON.stringify(payload)).toString('base64url')),
    ).toBeNull();
  });

  it('returns unauthorized only when WorkOS rejects the refresh token itself', async () => {
    global.fetch = jest.fn().mockResolvedValue({
      ok: false,
      status: 400,
      text: async () => '{"code":"invalid_grant"}',
    }) as unknown as typeof fetch;

    const statusMock = jest.fn().mockReturnThis();
    const jsonMock = jest.fn();
    const response = {
      status: statusMock,
      json: jsonMock,
    } as unknown as Response;

    await controller.refreshToken({ refreshToken: 'refresh-token' }, response);

    expect(statusMock).toHaveBeenCalledWith(401);
    expect(jsonMock).toHaveBeenCalledWith({
      error: 'Unauthorized',
      message: 'Refresh token is invalid or expired',
    });
  });

  it('still returns the rotated tokens when enrichment fails after the WorkOS exchange', async () => {
    // Once WorkOS has answered, the refresh token the client sent is spent.
    // A 5xx here would strand the client with a token that becomes
    // terminally invalid after the 30s replay grace window.
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        access_token: 'new-access-token',
        refresh_token: 'new-refresh-token',
        user: { id: 'user-1', email: 'user@example.com', first_name: 'User', last_name: 'One' },
      }),
    }) as unknown as typeof fetch;
    (
      controller as unknown as {
        workos: { userManagement: { listOrganizationMemberships: jest.Mock } };
      }
    ).workos.userManagement.listOrganizationMemberships.mockResolvedValue({
      autoPagination: jest.fn().mockResolvedValue([]),
    });
    jest
      .spyOn(
        controller as unknown as { buildSessionUserInfo: (...args: unknown[]) => Promise<unknown> },
        'buildSessionUserInfo',
      )
      .mockRejectedValue(new Error('database connection lost'));
    const statusMock = jest.fn().mockReturnThis();
    const response = { json: jest.fn(), status: statusMock } as unknown as Response;

    await controller.refreshToken({ refreshToken: 'refresh-token' }, response);

    expect(statusMock).not.toHaveBeenCalledWith(500);
    expect(response.json).toHaveBeenCalledWith(
      expect.objectContaining({
        token: 'new-access-token',
        refreshToken: 'new-refresh-token',
      }),
    );
    expect((response.json as jest.Mock).mock.calls[0][0]).not.toHaveProperty('user');
  });

  it('logs the WorkOS error body so terminal and retryable refresh failures are distinguishable', async () => {
    global.fetch = jest.fn().mockResolvedValue({
      ok: false,
      status: 400,
      text: async () => '{"code":"invalid_grant","message":"already used"}',
    }) as unknown as typeof fetch;
    const warn = jest
      .spyOn((controller as unknown as { logger: { warn: jest.Mock } }).logger, 'warn')
      .mockImplementation(() => undefined);
    const response = {
      status: jest.fn().mockReturnThis(),
      json: jest.fn(),
    } as unknown as Response;

    await controller.refreshToken({ refreshToken: 'refresh-token' }, response);

    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('status 400 (terminal): {"code":"invalid_grant"'),
    );
  });

  it('extends trusted capture across a refresh race only for the exact verified SID', async () => {
    const oldSession = {
      sid: 'session-stable',
      userId: 'user-1',
      organizationId: 'org-1',
      issuedAt: new Date(),
      expiresAt: new Date(Date.now() + 60_000),
    };
    const nextSession = { ...oldSession, expiresAt: new Date(Date.now() + 120_000) };
    sessionValidatorMock.getVerifiedSessionMetadata
      .mockResolvedValueOnce(oldSession)
      .mockResolvedValueOnce(nextSession);
    const rotateVerifiedSid = jest.fn().mockResolvedValue(true);
    (controller as unknown as { captureProvenance: unknown }).captureProvenance = {
      requiresTrustedContinuity: jest.fn().mockResolvedValue(true),
      rotateVerifiedSid,
    };
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        access_token: 'new-access-token',
        refresh_token: 'new-refresh-token',
        user: { id: 'user-1', email: 'user@example.com', first_name: 'User', last_name: 'One' },
      }),
    }) as unknown as typeof fetch;
    (
      controller as unknown as {
        workos: { userManagement: { listOrganizationMemberships: jest.Mock } };
      }
    ).workos.userManagement.listOrganizationMemberships.mockResolvedValue({
      autoPagination: jest.fn().mockResolvedValue([]),
    });
    jest
      .spyOn(
        controller as unknown as { buildSessionUserInfo: (...args: unknown[]) => Promise<unknown> },
        'buildSessionUserInfo',
      )
      .mockResolvedValue({ id: 'user-1' });
    const response = { json: jest.fn(), status: jest.fn().mockReturnThis() } as unknown as Response;
    await controller.refreshToken({ refreshToken: 'refresh-token' }, response, {
      headers: { authorization: 'Bearer current-access-token' },
    } as unknown as Request);
    expect(rotateVerifiedSid).toHaveBeenCalledWith({
      currentVerifiedSid: 'session-stable',
      nextVerifiedSid: 'session-stable',
      nextExpiresAt: nextSession.expiresAt,
      allowExpiredStableSidRefresh: true,
    });
    expect(response.json).toHaveBeenCalledWith(
      expect.objectContaining({
        captureTrusted: true,
        captureReauthRequired: false,
        captureReauthReason: null,
      }),
    );
  });

  it('never transfers trusted capture to a rotated same-user session family', async () => {
    const base = {
      userId: 'user-1',
      organizationId: 'org-1',
      issuedAt: new Date(),
      expiresAt: new Date(Date.now() + 60_000),
    };
    sessionValidatorMock.getVerifiedSessionMetadata
      .mockResolvedValueOnce({ ...base, sid: 'session-a' })
      .mockResolvedValueOnce({ ...base, sid: 'session-b' });
    const rotateVerifiedSid = jest.fn();
    (controller as unknown as { captureProvenance: unknown }).captureProvenance = {
      requiresTrustedContinuity: jest.fn().mockResolvedValue(true),
      rotateVerifiedSid,
    };
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        access_token: 'new-access-token',
        user: { id: 'user-1', email: 'user@example.com', first_name: 'User', last_name: 'One' },
      }),
    }) as unknown as typeof fetch;
    (
      controller as unknown as {
        workos: { userManagement: { listOrganizationMemberships: jest.Mock } };
      }
    ).workos.userManagement.listOrganizationMemberships.mockResolvedValue({
      autoPagination: jest.fn().mockResolvedValue([]),
    });
    jest
      .spyOn(
        controller as unknown as { buildSessionUserInfo: (...args: unknown[]) => Promise<unknown> },
        'buildSessionUserInfo',
      )
      .mockResolvedValue({ id: 'user-1' });
    const response = { json: jest.fn(), status: jest.fn().mockReturnThis() } as unknown as Response;
    await controller.refreshToken({ refreshToken: 'refresh-token-b' }, response, {
      headers: { authorization: 'Bearer access-token-a' },
    } as unknown as Request);
    expect(rotateVerifiedSid).not.toHaveBeenCalled();
    expect(response.json).toHaveBeenCalledWith(
      expect.objectContaining({
        captureTrusted: false,
        captureReauthRequired: true,
        captureReauthReason: 'SESSION_FAMILY_CHANGED',
      }),
    );
  });

  it('does not burn a PKCE exchange code on a wrong verifier and allows the later correct one', async () => {
    const correctVerifier = 'v'.repeat(43);
    const record = {
      id: 'exchange-1',
      codeChallenge: createHash('sha256').update(correctVerifier).digest('base64url'),
      accessToken: 'access-token',
      refreshToken: 'refresh-token',
      userPayload: JSON.stringify({
        id: 'user-1',
        captureCapability: { trusted: false, setupUnavailable: true, setupRetry: true },
      }),
    };
    const returning = jest.fn().mockResolvedValueOnce([]).mockResolvedValueOnce([record]);
    dbMock.delete.mockReturnValue({ where: jest.fn(() => ({ returning })) });
    const first = { status: jest.fn().mockReturnThis(), json: jest.fn() } as unknown as Response;
    const second = { status: jest.fn().mockReturnThis(), json: jest.fn() } as unknown as Response;

    await controller.exchangeDesktopCode(
      { exchange_code: 'exchange-code', code_verifier: 'x'.repeat(43) },
      first,
    );
    await controller.exchangeDesktopCode(
      { exchange_code: 'exchange-code', code_verifier: correctVerifier },
      second,
    );

    expect(first.status).toHaveBeenCalledWith(401);
    expect(second.json).toHaveBeenCalledWith(
      expect.objectContaining({
        token: 'access-token',
        refreshToken: 'refresh-token',
        captureTrusted: false,
        captureSetupUnavailable: true,
        captureSetupRetry: true,
      }),
    );
  });

  it('allows only one concurrent correct PKCE exchange winner', async () => {
    const verifier = 'z'.repeat(43);
    const record = {
      id: 'exchange-1',
      codeChallenge: createHash('sha256').update(verifier).digest('base64url'),
      accessToken: 'access-token',
      refreshToken: null,
      userPayload: '{}',
    };
    const returning = jest.fn().mockResolvedValueOnce([record]).mockResolvedValueOnce([]);
    dbMock.delete.mockReturnValue({ where: jest.fn(() => ({ returning })) });
    const responses = [0, 1].map(
      () => ({ status: jest.fn().mockReturnThis(), json: jest.fn() }) as unknown as Response,
    );
    await Promise.all(
      responses.map((response) =>
        controller.exchangeDesktopCode(
          { exchange_code: 'exchange-code', code_verifier: verifier },
          response,
        ),
      ),
    );
    expect(
      responses.filter((response) => (response.json as jest.Mock).mock.calls.length > 0),
    ).toHaveLength(2);
    expect(
      responses.filter((response) => (response.status as jest.Mock).mock.calls[0]?.[0] === 401),
    ).toHaveLength(1);
  });

  it('revokes the WorkOS session from the access token session id', async () => {
    const accessToken = 'verified-workos-access-token';
    sessionValidatorMock.getVerifiedSessionId.mockResolvedValue('session_logout_123');
    const request = {
      headers: { authorization: `Bearer ${accessToken}` },
      query: {},
    } as unknown as Request;
    const clearCookieMock = jest.fn();
    const jsonMock = jest.fn();
    const response = {
      clearCookie: clearCookieMock,
      json: jsonMock,
    } as unknown as Response;

    await controller.logout(request, response);

    expect(sessionValidatorMock.getVerifiedSessionId).toHaveBeenCalledWith(
      'verified-workos-access-token',
    );
    expect(
      (
        controller as unknown as {
          workos: { userManagement: { revokeSession: jest.Mock } };
        }
      ).workos.userManagement.revokeSession,
    ).toHaveBeenCalledWith({ sessionId: 'session_logout_123' });
    expect(clearCookieMock).toHaveBeenCalledWith(
      'wos-session',
      expect.objectContaining({ httpOnly: true, sameSite: 'lax' }),
    );
    expect(jsonMock).toHaveBeenCalledWith({ success: true });
  });

  it('revokes the WorkOS session from the browser session cookie', async () => {
    const accessToken = 'verified-cookie-workos-access-token';
    sessionValidatorMock.getVerifiedSessionId.mockResolvedValue('session_cookie_logout_123');
    const request = {
      headers: {},
      cookies: { 'wos-session': accessToken },
      query: {},
    } as unknown as Request;
    const response = {
      clearCookie: jest.fn(),
      json: jest.fn(),
    } as unknown as Response;

    await controller.logout(request, response);

    expect(sessionValidatorMock.getVerifiedSessionId).toHaveBeenCalledWith(accessToken);
    expect(
      (
        controller as unknown as {
          workos: { userManagement: { revokeSession: jest.Mock } };
        }
      ).workos.userManagement.revokeSession,
    ).toHaveBeenCalledWith({ sessionId: 'session_cookie_logout_123' });
  });

  it('still succeeds logout when the access token has no WorkOS session id', async () => {
    const accessToken = createJwt({ sub: 'workos-user-logout' });
    sessionValidatorMock.getVerifiedSessionId.mockResolvedValue(null);
    const request = {
      headers: { authorization: `Bearer ${accessToken}` },
      query: {},
    } as unknown as Request;
    const jsonMock = jest.fn();
    const response = {
      clearCookie: jest.fn(),
      json: jsonMock,
    } as unknown as Response;

    await controller.logout(request, response);

    expect(sessionValidatorMock.getVerifiedSessionId).toHaveBeenCalledWith(accessToken);
    expect(
      (
        controller as unknown as {
          workos: { userManagement: { revokeSession: jest.Mock } };
        }
      ).workos.userManagement.revokeSession,
    ).not.toHaveBeenCalled();
    expect(jsonMock).toHaveBeenCalledWith({ success: true });
  });

  it('does not revoke a WorkOS session from an unverified bearer token', async () => {
    sessionValidatorMock.getVerifiedSessionId.mockResolvedValue(null);
    const request = {
      headers: { authorization: 'Bearer forged.jwt.signature' },
      query: {},
    } as unknown as Request;
    const response = {
      clearCookie: jest.fn(),
      json: jest.fn(),
    } as unknown as Response;

    await controller.logout(request, response);

    expect(sessionValidatorMock.getVerifiedSessionId).toHaveBeenCalledWith('forged.jwt.signature');
    expect(
      (
        controller as unknown as {
          workos: { userManagement: { revokeSession: jest.Mock } };
        }
      ).workos.userManagement.revokeSession,
    ).not.toHaveBeenCalled();
  });

  it('saves the app language over any earlier choice, English included', async () => {
    const set = jest.fn().mockReturnValue({ where: jest.fn().mockResolvedValue(undefined) });
    dbMock.update.mockReturnValue({ set });

    await expect(
      controller.updateLanguage({ id: 'user-1' } as never, { language: 'en' }),
    ).resolves.toEqual({ success: true, language: 'en' });

    expect(set).toHaveBeenCalledWith({ appLanguage: 'en' });
  });

  it('rejects a language the app does not offer', async () => {
    await expect(
      controller.updateLanguage({ id: 'user-1' } as never, { language: 'de' }),
    ).rejects.toThrow(BadRequestException);
    expect(dbMock.update).not.toHaveBeenCalled();
  });
});
