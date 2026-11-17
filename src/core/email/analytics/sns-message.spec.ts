import { createSign, generateKeyPairSync } from 'node:crypto';
import {
  isSnsUrl,
  parseSnsEnvelope,
  snsStringToSign,
  SnsMessageVerifier,
  type SnsEnvelope,
} from './sns-message';

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const publicPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
const CERT_URL = 'https://sns.us-east-1.amazonaws.com/SimpleNotificationService-abc.pem';

function signed(message: Omit<SnsEnvelope, 'Signature'>): SnsEnvelope {
  const algorithm = message.SignatureVersion === '1' ? 'RSA-SHA1' : 'RSA-SHA256';
  const unsigned = { ...message, Signature: '' } as SnsEnvelope;
  const signature = createSign(algorithm).update(snsStringToSign(unsigned)).sign(privateKey, 'base64');
  return { ...unsigned, Signature: signature };
}

const notification = (overrides: Partial<SnsEnvelope> = {}) =>
  signed({
    Type: 'Notification',
    MessageId: 'sns-1',
    TopicArn: 'arn:aws:sns:us-east-1:123:collabute-dev-ses-events',
    Message: '{"eventType":"Send"}',
    Timestamp: '2026-11-17T10:00:00.000Z',
    SignatureVersion: '2',
    SigningCertURL: CERT_URL,
    ...overrides,
  });

describe('parseSnsEnvelope', () => {
  it('parses the text/plain JSON body SNS posts', () => {
    const message = notification();
    expect(parseSnsEnvelope(JSON.stringify(message))).toEqual(message);
    expect(parseSnsEnvelope(Buffer.from(JSON.stringify(message)))).toEqual(message);
    expect(parseSnsEnvelope(message)).toEqual(message);
  });

  it('rejects bodies that are not SNS messages', () => {
    expect(parseSnsEnvelope('not json')).toBeNull();
    expect(parseSnsEnvelope({})).toBeNull();
    expect(parseSnsEnvelope({ ...notification(), Type: 'Other' })).toBeNull();
    expect(parseSnsEnvelope({ ...notification(), Signature: 42 })).toBeNull();
    expect(parseSnsEnvelope({ ...notification(), Subject: {} })).toBeNull();
  });
});

describe('snsStringToSign', () => {
  it('signs notification fields in order and skips a missing Subject', () => {
    expect(snsStringToSign(notification())).toBe(
      'Message\n{"eventType":"Send"}\nMessageId\nsns-1\nTimestamp\n2026-11-17T10:00:00.000Z\n' +
        'TopicArn\narn:aws:sns:us-east-1:123:collabute-dev-ses-events\nType\nNotification\n',
    );
    expect(snsStringToSign(notification({ Subject: 'Hi' }))).toContain('Subject\nHi\nTimestamp');
  });

  it('includes SubscribeURL and Token for subscription confirmations', () => {
    const text = snsStringToSign(
      notification({ Type: 'SubscriptionConfirmation', SubscribeURL: 'https://sns.us-east-1.amazonaws.com/?x', Token: 't' }),
    );
    expect(text).toContain('SubscribeURL\nhttps://sns.us-east-1.amazonaws.com/?x\nTimestamp');
    expect(text).toContain('Token\nt\nTopicArn');
  });
});

describe('isSnsUrl', () => {
  it.each([
    ['https://sns.us-east-1.amazonaws.com/cert.pem', true],
    ['https://sns.eu-west-2.amazonaws.com/?Action=ConfirmSubscription', true],
    ['http://sns.us-east-1.amazonaws.com/cert.pem', false],
    ['https://sns.us-east-1.amazonaws.com.evil.com/cert.pem', false],
    ['https://evil.com/sns.us-east-1.amazonaws.com/cert.pem', false],
    ['https://sns.us-east-1.amazonaws.com:8443/cert.pem', false],
    ['not a url', false],
    [undefined, false],
  ])('%s -> %s', (url, expected) => {
    expect(isSnsUrl(url)).toBe(expected);
  });
});

describe('SnsMessageVerifier', () => {
  it('accepts SignatureVersion 1 and 2 messages signed by the SNS certificate', async () => {
    const fetcher = jest.fn().mockResolvedValue(publicPem);
    const verifier = new SnsMessageVerifier(fetcher);

    await expect(verifier.verify(notification())).resolves.toBe(true);
    await expect(verifier.verify(notification({ SignatureVersion: '1' }))).resolves.toBe(true);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher).toHaveBeenCalledWith(CERT_URL);
  });

  it('rejects a message changed after signing', async () => {
    const verifier = new SnsMessageVerifier(jest.fn().mockResolvedValue(publicPem));
    const tampered = { ...notification(), Message: '{"eventType":"Bounce"}' };
    await expect(verifier.verify(tampered)).resolves.toBe(false);
  });

  it('rejects a signature from another key', async () => {
    const other = generateKeyPairSync('rsa', { modulusLength: 2048 }).publicKey;
    const verifier = new SnsMessageVerifier(
      jest.fn().mockResolvedValue(other.export({ type: 'spki', format: 'pem' }).toString()),
    );
    await expect(verifier.verify(notification())).resolves.toBe(false);
  });

  it('never fetches a certificate from outside SNS', async () => {
    const fetcher = jest.fn().mockResolvedValue(publicPem);
    const verifier = new SnsMessageVerifier(fetcher);

    await expect(
      verifier.verify(notification({ SigningCertURL: 'https://attacker.example.com/cert.pem' })),
    ).resolves.toBe(false);
    await expect(
      verifier.verify(notification({ SigningCertURL: 'https://sns.us-east-1.amazonaws.com/cert.txt' })),
    ).resolves.toBe(false);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('rejects unknown signature versions', async () => {
    const verifier = new SnsMessageVerifier(jest.fn().mockResolvedValue(publicPem));
    await expect(verifier.verify({ ...notification(), SignatureVersion: '3' })).resolves.toBe(false);
  });

  it('fetches the certificate again after a failed fetch', async () => {
    const fetcher = jest
      .fn()
      .mockRejectedValueOnce(new Error('timeout'))
      .mockResolvedValueOnce(publicPem);
    const verifier = new SnsMessageVerifier(fetcher);

    await expect(verifier.verify(notification())).rejects.toThrow('timeout');
    await expect(verifier.verify(notification())).resolves.toBe(true);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
});
