import { SESv2Client, SendEmailCommand } from '@aws-sdk/client-sesv2';
import { createElement } from 'react';
import type { ConfigService } from '@/core/config/config.service';
import { MailerService } from './mailer.service';

describe('MailerService', () => {
  let sendSpy: jest.SpyInstance;
  let config: Record<string, string | undefined>;

  function buildMailer(): MailerService {
    const configService = { get: (key: string) => config[key] };
    return new MailerService(configService as unknown as ConfigService);
  }

  function sentInput() {
    const command = sendSpy.mock.calls[0][0] as SendEmailCommand;
    expect(command).toBeInstanceOf(SendEmailCommand);
    return command.input;
  }

  beforeEach(() => {
    config = { EMAIL_FROM_ADDRESS: 'team@collabute.ai' };
    sendSpy = jest
      .spyOn(SESv2Client.prototype, 'send')
      .mockImplementation(() => Promise.resolve({ MessageId: 'ses-msg-1' }));
  });

  afterEach(() => {
    sendSpy.mockRestore();
  });

  it('renders a React element to HTML and plain text', async () => {
    const mailer = buildMailer();

    await mailer.send({
      from: 'Collabute AI <team@collabute.ai>',
      to: 'ada@example.com',
      subject: 'Héllo',
      react: createElement('html', null, createElement('body', null, createElement('p', null, 'Hello Ada'))),
    });

    const input = sentInput();
    expect(input.FromEmailAddress).toBe('Collabute AI <team@collabute.ai>');
    expect(input.Destination?.ToAddresses).toEqual(['ada@example.com']);
    expect(input.Content?.Simple?.Subject).toEqual({ Data: 'Héllo', Charset: 'UTF-8' });
    const body = input.Content?.Simple?.Body;
    expect(body?.Html?.Charset).toBe('UTF-8');
    expect(body?.Html?.Data).toContain('<p>Hello Ada</p>');
    expect(body?.Text?.Charset).toBe('UTF-8');
    expect(body?.Text?.Data).toContain('Hello Ada');
    expect(body?.Text?.Data).not.toContain('<p>');
  });

  it('passes plain text, cc, bcc and tags through', async () => {
    const mailer = buildMailer();

    await mailer.send({
      from: 'team@collabute.ai',
      to: ['a@example.com', 'b@example.com'],
      cc: 'c@example.com',
      bcc: 'team@collabute.com',
      subject: 'Plain',
      text: 'Just text',
      tags: [{ name: 'source', value: 'support-reply' }],
    });

    const input = sentInput();
    expect(input.Destination).toEqual({
      ToAddresses: ['a@example.com', 'b@example.com'],
      CcAddresses: ['c@example.com'],
      BccAddresses: ['team@collabute.com'],
    });
    expect(input.Content?.Simple?.Body).toEqual({ Text: { Data: 'Just text', Charset: 'UTF-8' } });
    expect(input.EmailTags).toEqual([{ Name: 'source', Value: 'support-reply' }]);
  });

  it('applies EMAIL_REPLY_TO when the caller sets no reply-to', async () => {
    config.EMAIL_REPLY_TO = 'team@collabute.com';
    const mailer = buildMailer();

    await mailer.send({ from: 'team@collabute.ai', to: 'ada@example.com', subject: 's', text: 't' });

    expect(sentInput().ReplyToAddresses).toEqual(['team@collabute.com']);
  });

  it("keeps the caller's reply-to over EMAIL_REPLY_TO", async () => {
    config.EMAIL_REPLY_TO = 'team@collabute.com';
    const mailer = buildMailer();

    await mailer.send({
      from: 'team@collabute.ai',
      to: 'team@collabute.com',
      replyTo: 'ada@example.com',
      subject: 's',
      text: 't',
    });

    expect(sentInput().ReplyToAddresses).toEqual(['ada@example.com']);
  });

  it('omits reply-to and the configuration set when neither is configured', async () => {
    const mailer = buildMailer();

    await mailer.send({ from: 'team@collabute.ai', to: 'ada@example.com', subject: 's', text: 't' });

    const input = sentInput();
    expect(input.ReplyToAddresses).toBeUndefined();
    expect(input).not.toHaveProperty('ConfigurationSetName');
  });

  it('passes SES_CONFIGURATION_SET as ConfigurationSetName', async () => {
    config.SES_CONFIGURATION_SET = 'collabute-transactional';
    const mailer = buildMailer();

    await mailer.send({ from: 'team@collabute.ai', to: 'ada@example.com', subject: 's', text: 't' });

    expect(sentInput().ConfigurationSetName).toBe('collabute-transactional');
  });

  it('returns the SES MessageId', async () => {
    const mailer = buildMailer();

    await expect(
      mailer.send({ from: 'team@collabute.ai', to: 'ada@example.com', subject: 's', text: 't' }),
    ).resolves.toEqual({ messageId: 'ses-msg-1' });
  });

  it('propagates SES errors', async () => {
    sendSpy.mockImplementation(() =>
      Promise.reject(new Error('Email address is not verified: team@collabute.com')),
    );
    const mailer = buildMailer();

    await expect(
      mailer.send({ from: 'team@collabute.com', to: 'ada@example.com', subject: 's', text: 't' }),
    ).rejects.toThrow('Email address is not verified');
  });

  it('uses SES_REGION, then AWS_REGION, then us-east-1', async () => {
    config.SES_REGION = 'eu-west-1';
    config.AWS_REGION = 'us-west-2';
    await expect(buildMailer()['client'].config.region()).resolves.toBe('eu-west-1');

    config.SES_REGION = undefined;
    await expect(buildMailer()['client'].config.region()).resolves.toBe('us-west-2');

    config.AWS_REGION = undefined;
    await expect(buildMailer()['client'].config.region()).resolves.toBe('us-east-1');
  });

  it('is configured only when EMAIL_FROM_ADDRESS is set', () => {
    expect(buildMailer().isConfigured()).toBe(true);

    config.EMAIL_FROM_ADDRESS = undefined;
    expect(buildMailer().isConfigured()).toBe(false);

    config.EMAIL_FROM_ADDRESS = '   ';
    expect(buildMailer().isConfigured()).toBe(false);
  });
});
