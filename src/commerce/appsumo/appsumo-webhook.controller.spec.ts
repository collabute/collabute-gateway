import {
  BadRequestException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { AppSumoWebhookController } from './appsumo-webhook.controller';
import { signAppSumoPayload } from './appsumo-signature';

const PRIVATE_KEY = 'test-appsumo-key';

describe('AppSumoWebhookController', () => {
  let config: Record<string, string | undefined>;
  let licensing: { handleWebhook: jest.Mock };
  let controller: AppSumoWebhookController;

  beforeEach(() => {
    config = { APPSUMO_PRIVATE_KEY: PRIVATE_KEY };
    licensing = { handleWebhook: jest.fn().mockResolvedValue(undefined) };
    controller = new AppSumoWebhookController(
      { get: jest.fn((key: string) => config[key]) } as never,
      licensing as never,
    );
  });

  function deliver(
    body: Record<string, unknown>,
    options: { signature?: string; key?: string } = {},
  ) {
    const rawBody = Buffer.from(JSON.stringify(body));
    const timestamp = String(Date.now());
    const signature =
      options.signature ?? signAppSumoPayload(options.key ?? PRIVATE_KEY, timestamp, rawBody);
    return controller.handleWebhook({ rawBody, body } as never, signature, timestamp);
  }

  const base = {
    license_key: '3794577c-3dbc-11ec-9bbc-0242ac130002',
    license_status: 'inactive',
    event_timestamp: 1318781876406,
    created_at: 1318738512,
    tier: 1,
  };

  it.each(['purchase', 'activate', 'upgrade', 'downgrade', 'deactivate', 'migrate'])(
    'answers %s with the event and success = true',
    async (event) => {
      await expect(
        deliver({
          ...base,
          event,
          prev_license_key: 'c86ad3d7-3942-4d11-8814-b0bd81971691',
          test: false,
        }),
      ).resolves.toEqual({ success: true, event });
      expect(licensing.handleWebhook).toHaveBeenCalledWith(expect.objectContaining({ event }));
    },
  );

  it.each(['purchase', 'activate', 'deactivate'])(
    'answers the portal test %s event',
    async (event) => {
      await expect(
        deliver({
          ...base,
          license_key: '00000000-aaaa-1111-bbbb-abcdef012345',
          event,
          test: true,
          extra: { reason: 'Test event' },
        }),
      ).resolves.toEqual({ success: true, event });
    },
  );

  it('rejects an invalid signature without processing', async () => {
    await expect(
      deliver({ ...base, event: 'activate' }, { key: 'wrong-key' }),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    await expect(deliver({ ...base, event: 'activate' }, { signature: '' })).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    expect(licensing.handleWebhook).not.toHaveBeenCalled();
  });

  it('rejects a body that was changed after signing', async () => {
    const rawBody = Buffer.from(JSON.stringify({ ...base, event: 'activate' }));
    const timestamp = String(Date.now());
    const signature = signAppSumoPayload(PRIVATE_KEY, timestamp, rawBody);
    const forged = Buffer.from(JSON.stringify({ ...base, event: 'activate', tier: 3 }));
    await expect(
      controller.handleWebhook(
        { rawBody: forged, body: JSON.parse(forged.toString()) } as never,
        signature,
        timestamp,
      ),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('rejects a correctly signed request dated more than 5 minutes ago', async () => {
    const rawBody = Buffer.from(JSON.stringify({ ...base, event: 'activate' }));
    const timestamp = String(Date.now() - 10 * 60 * 1000);
    const signature = signAppSumoPayload(PRIVATE_KEY, timestamp, rawBody);
    await expect(
      controller.handleWebhook(
        { rawBody, body: JSON.parse(rawBody.toString()) } as never,
        signature,
        timestamp,
      ),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(licensing.handleWebhook).not.toHaveBeenCalled();
  });

  it('rejects a signed payload without a license key or event', async () => {
    await expect(deliver({ event: 'activate' })).rejects.toBeInstanceOf(BadRequestException);
    expect(licensing.handleWebhook).not.toHaveBeenCalled();
  });

  it('answers 503 when APPSUMO_PRIVATE_KEY is unset', async () => {
    config = {};
    await expect(deliver({ ...base, event: 'activate' })).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
    expect(licensing.handleWebhook).not.toHaveBeenCalled();
  });
});
