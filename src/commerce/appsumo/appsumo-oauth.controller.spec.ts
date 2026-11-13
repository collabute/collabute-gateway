import { AppSumoOAuthController } from './appsumo-oauth.controller';

interface FakeResponse {
  statusCode: number;
  headers: Record<string, string>;
  body?: string;
  cookies: Array<{ name: string; value: string; options: Record<string, unknown> }>;
  cleared: string[];
  status(code: number): FakeResponse;
  type(value: string): FakeResponse;
  send(body: string): FakeResponse;
  redirect(location: string): FakeResponse;
  cookie(name: string, value: string, options: Record<string, unknown>): FakeResponse;
  clearCookie(name: string): FakeResponse;
}

function fakeResponse(): FakeResponse {
  const response: FakeResponse = {
    statusCode: 200,
    headers: {},
    cookies: [],
    cleared: [],
    status(code) {
      response.statusCode = code;
      return response;
    },
    type(value) {
      response.headers['content-type'] = value;
      return response;
    },
    send(body) {
      response.body = body;
      return response;
    },
    redirect(location) {
      response.statusCode = 302;
      response.headers.location = location;
      return response;
    },
    cookie(name, value, options) {
      response.cookies.push({ name, value, options });
      return response;
    },
    clearCookie(name) {
      response.cleared.push(name);
      return response;
    },
  };
  return response;
}

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('AppSumoOAuthController', () => {
  let config: Record<string, string | undefined>;
  let licensing: {
    startClaim: jest.Mock;
    findClaim: jest.Mock;
    completeClaim: jest.Mock;
  };
  let controller: AppSumoOAuthController;
  let fetchSpy: jest.SpyInstance;

  beforeEach(() => {
    config = {
      APPSUMO_CLIENT_ID: 'client-id',
      APPSUMO_CLIENT_SECRET: 'client-secret',
      APP_URL: 'https://api-dev.collabute.ai',
      LANDING_URL: 'https://collabute.ai',
    };
    licensing = {
      startClaim: jest.fn().mockResolvedValue('claim-token'),
      findClaim: jest.fn().mockResolvedValue({ licenseKey: 'lk' }),
      completeClaim: jest
        .fn()
        .mockResolvedValue({ outcome: 'linked', license: { licenseKey: 'lk' } }),
    };
    controller = new AppSumoOAuthController(
      { get: jest.fn((key: string) => config[key]), isProduction: true } as never,
      licensing as never,
    );
    fetchSpy = jest.spyOn(global, 'fetch');
  });

  afterEach(() => {
    fetchSpy.mockRestore();
  });

  describe('GET /api/appsumo/oauth/redirect', () => {
    it('answers the bare validation GET with 200 and no Location header', async () => {
      const response = fakeResponse();
      await controller.redirect({ query: {} } as never, response as never);
      expect(response.statusCode).toBe(200);
      expect(response.headers.location).toBeUndefined();
      expect(fetchSpy).not.toHaveBeenCalled();
    });

    it('still answers 200 without a code when the AppSumo env is unset', async () => {
      config = {};
      const response = fakeResponse();
      await controller.redirect({ query: {} } as never, response as never);
      expect(response.statusCode).toBe(200);
      expect(response.headers.location).toBeUndefined();
    });

    it('answers 503 for a code when the AppSumo env is unset', async () => {
      config = {};
      const response = fakeResponse();
      await controller.redirect({ query: { code: 'abc' } } as never, response as never);
      expect(response.statusCode).toBe(503);
      expect(response.headers.location).toBeUndefined();
    });

    it('refuses a license AppSumo reports as deactivated without starting a claim', async () => {
      fetchSpy
        .mockResolvedValueOnce(jsonResponse({ access_token: 'access-1', token_type: 'bearer' }))
        .mockResolvedValueOnce(
          jsonResponse({
            license_key: 'd8bfa201-d8c0-4bc8-a27c-b1c12efa4a5a',
            status: 'deactivated',
          }),
        );
      const response = fakeResponse();
      await controller.redirect({ query: { code: 'abc' } } as never, response as never);
      expect(response.statusCode).toBe(403);
      expect(response.headers.location).toBeUndefined();
      expect(licensing.startClaim).not.toHaveBeenCalled();
    });

    it('exchanges the code, fetches the license, and continues to the claim page', async () => {
      fetchSpy
        .mockResolvedValueOnce(
          jsonResponse({
            access_token: 'access-1',
            token_type: 'bearer',
            expires_in: 3600,
            refresh_token: 'r',
            id_token: 'i',
            error: '',
          }),
        )
        .mockResolvedValueOnce(
          jsonResponse({
            license_key: 'd8bfa201-d8c0-4bc8-a27c-b1c12efa4a5a',
            status: 'active',
            scopes: ['read_license'],
          }),
        );
      const response = fakeResponse();

      await controller.redirect(
        {
          query: { code: '1d512d96ba99465ba9942bdf282233ea', redirect: 'https://evil.example' },
        } as never,
        response as never,
      );

      const [tokenUrl, tokenInit] = fetchSpy.mock.calls[0] as [string, RequestInit];
      expect(tokenUrl).toBe('https://appsumo.com/openid/token/');
      expect(tokenInit.method).toBe('POST');
      expect(JSON.parse(tokenInit.body as string)).toEqual({
        client_id: 'client-id',
        client_secret: 'client-secret',
        code: '1d512d96ba99465ba9942bdf282233ea',
        redirect_uri: 'https://api-dev.collabute.ai/api/appsumo/oauth/redirect',
        grant_type: 'authorization_code',
      });
      const licenseUrl = String(fetchSpy.mock.calls[1][0]);
      expect(licenseUrl).toBe('https://appsumo.com/openid/license_key/?access_token=access-1');

      expect(licensing.startClaim).toHaveBeenCalledWith('d8bfa201-d8c0-4bc8-a27c-b1c12efa4a5a');
      expect(response.cookies).toEqual([
        expect.objectContaining({
          name: 'appsumo_claim',
          value: 'claim-token',
          options: expect.objectContaining({
            httpOnly: true,
            secure: true,
            sameSite: 'lax',
            path: '/api/appsumo',
          }),
        }),
      ]);
      expect(response.headers.location).toBe('/api/appsumo/claim');
    });

    it('shows an error page without redirecting when AppSumo rejects the code', async () => {
      fetchSpy.mockResolvedValueOnce(jsonResponse({ error: 'invalid_grant' }, 400));
      const response = fakeResponse();
      await controller.redirect({ query: { code: 'used' } } as never, response as never);
      expect(response.statusCode).toBe(502);
      expect(response.headers.location).toBeUndefined();
      expect(licensing.startClaim).not.toHaveBeenCalled();
    });
  });

  describe('GET /api/appsumo/claim', () => {
    it('sends a signed-out browser to the existing sign-up/sign-in page', async () => {
      const response = fakeResponse();
      await controller.claim(
        { cookies: { appsumo_claim: 'claim-token' } } as never,
        response as never,
      );
      expect(response.headers.location).toBe(
        '/api/auth/web/login?return_to=%2Fapi%2Fappsumo%2Fclaim&screen_hint=sign-up',
      );
      expect(licensing.completeClaim).not.toHaveBeenCalled();
    });

    it('links the license for a signed-in user and lands on the app', async () => {
      const response = fakeResponse();
      await controller.claim(
        {
          cookies: { appsumo_claim: 'claim-token' },
          user: { id: 'user_1', activeOrganizationId: 'org_1' },
        } as never,
        response as never,
      );
      expect(licensing.completeClaim).toHaveBeenCalledWith('claim-token', {
        id: 'user_1',
        activeOrganizationId: 'org_1',
      });
      expect(response.cleared).toEqual(['appsumo_claim']);
      expect(response.headers.location).toBe('https://collabute.ai/app?appsumo=activated');
    });

    it('refuses a license that another account holds', async () => {
      licensing.completeClaim.mockResolvedValue({ outcome: 'taken' });
      const response = fakeResponse();
      await controller.claim(
        {
          cookies: { appsumo_claim: 'claim-token' },
          user: { id: 'user_2', activeOrganizationId: null },
        } as never,
        response as never,
      );
      expect(response.statusCode).toBe(409);
      expect(response.headers.location).toBeUndefined();
    });

    it('answers 400 without a valid claim cookie', async () => {
      licensing.findClaim.mockResolvedValue(null);
      for (const request of [{ cookies: {} }, { cookies: { appsumo_claim: 'stale' } }]) {
        const response = fakeResponse();
        await controller.claim(request as never, response as never);
        expect(response.statusCode).toBe(400);
        expect(response.headers.location).toBeUndefined();
      }
    });
  });
});
