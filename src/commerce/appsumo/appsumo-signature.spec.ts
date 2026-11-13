import { signAppSumoPayload, verifyAppSumoSignature } from './appsumo-signature';

describe('AppSumo webhook signature', () => {
  const privateKey = 'c73455d8-0f64-4354-bd64-1f454a227104';
  const timestamp = '1625165884119';
  const rawBody = Buffer.from(
    '{"license_key":"3794577c-3dbc-11ec-9bbc-0242ac130002","event":"purchase","status":"active","event_timestamp":1318781876406,"test":false}',
  );

  it('signs hex HMAC-SHA256 over the timestamp followed by the raw body', () => {
    expect(signAppSumoPayload(privateKey, timestamp, rawBody)).toBe(
      'e8f1b04eab1a8775a92c402c871db838e2f3843757fa3f6437d22079cfa68d9f',
    );
  });

  it('accepts a valid signature', () => {
    const signature = signAppSumoPayload(privateKey, timestamp, rawBody);
    expect(verifyAppSumoSignature({ privateKey, timestamp, signature, rawBody })).toBe(true);
    expect(
      verifyAppSumoSignature({
        privateKey,
        timestamp,
        signature: signature.toUpperCase(),
        rawBody,
      }),
    ).toBe(true);
  });

  it('rejects a tampered body, a different timestamp, the wrong key, or missing headers', () => {
    const signature = signAppSumoPayload(privateKey, timestamp, rawBody);
    const tampered = Buffer.from(rawBody.toString().replace('purchase', 'activate'));

    expect(verifyAppSumoSignature({ privateKey, timestamp, signature, rawBody: tampered })).toBe(
      false,
    );
    expect(
      verifyAppSumoSignature({ privateKey, timestamp: '1625165884120', signature, rawBody }),
    ).toBe(false);
    expect(verifyAppSumoSignature({ privateKey: 'other-key', timestamp, signature, rawBody })).toBe(
      false,
    );
    expect(verifyAppSumoSignature({ privateKey, timestamp: undefined, signature, rawBody })).toBe(
      false,
    );
    expect(verifyAppSumoSignature({ privateKey, timestamp, signature: undefined, rawBody })).toBe(
      false,
    );
    expect(verifyAppSumoSignature({ privateKey, timestamp, signature: 'abc', rawBody })).toBe(
      false,
    );
  });
});
