import { BadRequestException, ForbiddenException, ServiceUnavailableException } from '@nestjs/common';
import type { Request } from 'express';
import type { ConfigService } from '@/core/config/config.service';
import type { EmailAnalyticsService } from './email-analytics.service';
import { SesWebhookController } from './ses-webhook.controller';
import type { SnsEnvelope, SnsMessageVerifier } from './sns-message';

const TOPIC = 'arn:aws:sns:us-east-1:123:collabute-dev-ses-events';

const sesEvent = {
  eventType: 'Delivery',
  mail: { timestamp: '2026-11-17T10:00:00.000Z', messageId: 'ses-1', destination: ['ada@example.com'] },
  delivery: { timestamp: '2026-11-17T10:00:02.000Z', recipients: ['ada@example.com'] },
};

const envelope = (overrides: Partial<SnsEnvelope> = {}): SnsEnvelope => ({
  Type: 'Notification',
  MessageId: 'sns-1',
  TopicArn: TOPIC,
  Message: JSON.stringify(sesEvent),
  Timestamp: '2026-11-17T10:00:03.000Z',
  SignatureVersion: '2',
  Signature: 'c2ln',
  SigningCertURL: 'https://sns.us-east-1.amazonaws.com/cert.pem',
  ...overrides,
});

describe('SesWebhookController', () => {
  let verify: jest.Mock;
  let ingest: jest.Mock;
  let fetchSpy: jest.SpyInstance;

  function controller(topic: string | null = TOPIC) {
    const config = { get: (key: string) => (key === 'SES_EVENTS_TOPIC_ARN' ? (topic ?? undefined) : undefined) };
    return new SesWebhookController(
      config as unknown as ConfigService,
      { ingest } as unknown as EmailAnalyticsService,
      { verify } as unknown as SnsMessageVerifier,
    );
  }
  const post = (body: unknown) => ({ body }) as Request;

  beforeEach(() => {
    verify = jest.fn().mockResolvedValue(true);
    ingest = jest.fn().mockResolvedValue('stored');
    fetchSpy = jest.spyOn(global, 'fetch').mockResolvedValue(new Response('ok', { status: 200 }));
  });

  afterEach(() => fetchSpy.mockRestore());

  it('stores a signed SES event from the configured topic', async () => {
    await expect(controller().receive(post(JSON.stringify(envelope())))).resolves.toEqual({ status: 'stored' });
    expect(verify).toHaveBeenCalledWith(envelope());
    expect(ingest).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'delivery', sesMessageId: 'ses-1', recipients: ['ada@example.com'] }),
    );
  });

  it('reports a redelivered event as a duplicate', async () => {
    ingest.mockResolvedValue('duplicate');
    await expect(controller().receive(post(envelope()))).resolves.toEqual({ status: 'duplicate' });
  });

  it('rejects bodies that are not SNS messages', async () => {
    await expect(controller().receive(post('{"hello":1}'))).rejects.toBeInstanceOf(BadRequestException);
    expect(ingest).not.toHaveBeenCalled();
  });

  it('refuses everything until a topic is configured', async () => {
    await expect(controller(null).receive(post(envelope()))).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
    expect(verify).not.toHaveBeenCalled();
  });

  it('rejects messages from another topic before checking the signature', async () => {
    await expect(
      controller().receive(post(envelope({ TopicArn: 'arn:aws:sns:us-east-1:999:other' }))),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(verify).not.toHaveBeenCalled();
  });

  it('rejects an invalid signature', async () => {
    verify.mockResolvedValue(false);
    await expect(controller().receive(post(envelope()))).rejects.toBeInstanceOf(ForbiddenException);
    expect(ingest).not.toHaveBeenCalled();
  });

  it('confirms a subscription by visiting its SNS SubscribeURL', async () => {
    const subscribeUrl = 'https://sns.us-east-1.amazonaws.com/?Action=ConfirmSubscription&Token=t';
    const confirmation = envelope({ Type: 'SubscriptionConfirmation', SubscribeURL: subscribeUrl, Token: 't' });

    await expect(controller().receive(post(confirmation))).resolves.toEqual({ status: 'confirmed' });
    expect(fetchSpy).toHaveBeenCalledWith(subscribeUrl, expect.objectContaining({ redirect: 'error' }));
    expect(ingest).not.toHaveBeenCalled();
  });

  it('never visits a SubscribeURL outside SNS', async () => {
    const confirmation = envelope({
      Type: 'SubscriptionConfirmation',
      SubscribeURL: 'https://attacker.example.com/confirm',
      Token: 't',
    });
    await expect(controller().receive(post(confirmation))).rejects.toBeInstanceOf(BadRequestException);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('fails the confirmation so SNS retries when SNS answers with an error', async () => {
    fetchSpy.mockResolvedValue(new Response('no', { status: 500 }));
    const confirmation = envelope({
      Type: 'SubscriptionConfirmation',
      SubscribeURL: 'https://sns.us-east-1.amazonaws.com/?Action=ConfirmSubscription',
      Token: 't',
    });
    await expect(controller().receive(post(confirmation))).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
  });

  it('acknowledges notifications that are not SES email events', async () => {
    await expect(controller().receive(post(envelope({ Message: 'hello' })))).resolves.toEqual({
      status: 'ignored',
    });
    expect(ingest).not.toHaveBeenCalled();
  });
});
