import { Test, TestingModule } from '@nestjs/testing';
import type { Request, Response } from 'express';
import { AuthController } from './auth.controller';
import { ConfigService } from '@/core/config/config.service';
import { DrizzleService } from '@/database/drizzle.service';
import { JITProvisioningService } from '@/identity/session/services/jit-provisioning.service';
import { OnboardingService } from '@/identity/onboarding/onboarding.service';
import { SESSION_VALIDATOR } from '@/identity/session/interfaces/session-validator.interface';

function createJwt(payload: Record<string, unknown>): string {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${header}.${body}.signature`;
}

const TEST_CODE_CHALLENGE = 'A'.repeat(43);
const TEST_CLIENT_STATE = 's'.repeat(32);

function encodeState(payload: Record<string, unknown>): string {
  return Buffer.from(JSON.stringify(payload)).toString('base64url');
}

function encodeLoginState(payload: Record<string, unknown>): string {
  return Buffer.from(JSON.stringify(payload)).toString('base64url');
}

const validMobileChallenge = 'a'.repeat(43);
const validMobileState = 'b'.repeat(22);

function createSelectChain(result: unknown[] = []) {
  return {
    from: jest.fn().mockReturnThis(),
    innerJoin: jest.fn().mockReturnThis(),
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
  };

  beforeEach(async () => {
    jest.clearAllMocks();
    sessionValidatorMock.getVerifiedSessionId.mockResolvedValue(null);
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
        listOrganizationMemberships: jest.fn(),
        revokeSession: jest.fn().mockResolvedValue(undefined),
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

  it('maps /api/auth/login redirect param to desktop login return_to', async () => {
    const request = {
      query: { redirect: 'https://collabute.ai/share/abc123' },
    } as unknown as Request;

    const redirectMock = jest.fn();
    const response = {
      redirect: redirectMock,
    } as unknown as Response;

    await controller.login(request, response);

    expect(redirectMock).toHaveBeenCalledWith(
      '/api/auth/desktop/login?return_to=https%3A%2F%2Fcollabute.ai%2Fshare%2Fabc123',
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
        }),
      },
    } as unknown as Request;

    await controller.desktopCallback(request, { redirect: jest.fn() } as unknown as Response);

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
      }),
    );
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
      query: { error: 'access_denied', error_description: 'User cancelled' },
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
});
