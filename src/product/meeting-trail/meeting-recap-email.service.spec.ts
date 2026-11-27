import {
  BadRequestException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  NotFoundException,
} from '@nestjs/common';
import type { RequestUser } from '@/identity/session/types';
import {
  MeetingRecapEmailService,
  RECAP_RECIPIENTS_PER_HOUR,
  RECAP_SENDS_PER_HOUR,
} from './meeting-recap-email.service';

const user = {
  id: 'user_1',
  email: 'Dana@Acme.com',
  name: 'Dana Reyes',
  membership: { role: 'member' },
} as unknown as RequestUser;

const ownMeeting = {
  id: 'meeting_1',
  title: 'Weekly sync',
  createdBy: 'user_1',
  accessible: true,
  participant: true,
};

interface Options {
  meeting?: Partial<typeof ownMeeting> | null;
  allowed?: boolean;
  config?: Record<string, string | undefined>;
}

function setup(options: Options = {}) {
  const meetingRow = options.meeting === null ? undefined : { ...ownMeeting, ...options.meeting };
  const builder: Record<string, unknown> = {};
  for (const method of ['from', 'where']) builder[method] = () => builder;
  builder.limit = async () => (meetingRow ? [meetingRow] : []);
  const drizzle = { db: { select: () => builder } };

  const mailer = {
    isConfigured: () => true,
    send: jest.fn(async () => ({ messageId: 'ses_1' })),
  };
  const redis = {
    isAvailable: () => true,
    consumeFixedWindow: jest.fn(async () => ({
      allowed: options.allowed ?? true,
      count: 1,
      retryAfterSeconds: 120,
    })),
  };
  const config: Record<string, string | undefined> = {
    EMAIL_FROM_ADDRESS: 'Collabute AI <team@collabute.ai>',
    ...options.config,
  };
  const configService = { get: (key: string) => config[key], isProduction: true };
  const meetingTrail = { insertEmailShares: jest.fn(async () => undefined) };

  const service = new MeetingRecapEmailService(
    drizzle as never,
    mailer as never,
    redis as never,
    configService as never,
    meetingTrail as never,
  );
  return { service, mailer, redis, meetingTrail };
}

const request = {
  meetingId: 'meeting_1',
  organizationId: 'org_1',
  user,
  to: ['sam@acme.com', 'lee@acme.com'],
  message: '## Decisions\n- Ship it',
};

describe('MeetingRecapEmailService', () => {
  it('sends one branded email and records a share per recipient', async () => {
    const { service, mailer, redis, meetingTrail } = setup();

    await expect(
      service.send({ ...request, linkUrl: 'https://collabute.ai/share/tok_1' }),
    ).resolves.toEqual({ success: true, sent: 2 });

    expect(mailer.send).toHaveBeenCalledTimes(1);
    expect(mailer.send).toHaveBeenCalledWith(
      expect.objectContaining({
        from: '"Dana Reyes via Collabute" <team@collabute.ai>',
        replyTo: 'Dana@Acme.com',
        to: ['sam@acme.com', 'lee@acme.com'],
        subject: 'Recap: Weekly sync',
        tags: [{ name: 'kind', value: 'meeting_recap' }],
        template: 'meeting-recap',
        userId: 'user_1',
        organizationId: 'org_1',
      }),
    );
    const sent = (mailer.send.mock.calls[0] as unknown[])[0] as { text: string; react: unknown };
    expect(sent.text).toContain('Open meeting notes: https://collabute.ai/share/tok_1');
    expect(sent.react).toBeDefined();

    expect(redis.consumeFixedWindow).toHaveBeenCalledWith(
      expect.stringMatching(/^meeting-recap:sends:/),
      RECAP_SENDS_PER_HOUR,
      3600,
    );
    expect(redis.consumeFixedWindow).toHaveBeenCalledWith(
      expect.stringMatching(/^meeting-recap:recipients:/),
      RECAP_RECIPIENTS_PER_HOUR,
      3600,
      2,
    );
    expect(meetingTrail.insertEmailShares).toHaveBeenCalledWith({
      meetingId: 'meeting_1',
      organizationId: 'org_1',
      userId: 'user_1',
      recipients: ['sam@acme.com', 'lee@acme.com'],
      externalRef: 'ses_1',
    });
  });

  it('returns 404 when the meeting is missing or not visible', async () => {
    for (const meeting of [null, { accessible: false }]) {
      const { service, mailer } = setup({ meeting });
      await expect(service.send(request)).rejects.toBeInstanceOf(NotFoundException);
      expect(mailer.send).not.toHaveBeenCalled();
    }
  });

  it('refuses viewers who cannot share the meeting', async () => {
    for (const meeting of [
      { createdBy: 'someone_else' },
      { createdBy: 'someone_else', participant: false },
    ]) {
      const { service, mailer } = setup({ meeting });
      await expect(service.send(request)).rejects.toBeInstanceOf(ForbiddenException);
      expect(mailer.send).not.toHaveBeenCalled();
    }
  });

  it('lets a workspace admin who took part share someone else’s meeting', async () => {
    const { service } = setup({ meeting: { createdBy: 'someone_else' } });
    const admin = { ...user, membership: { role: 'admin' } } as unknown as RequestUser;
    await expect(service.send({ ...request, user: admin })).resolves.toEqual({
      success: true,
      sent: 2,
    });
  });

  it('rejects a link that is not a Collabute share link with 400', async () => {
    const { service, mailer } = setup();
    await expect(
      service.send({ ...request, linkUrl: 'https://evil.example/share/tok_1' }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(mailer.send).not.toHaveBeenCalled();
  });

  it('returns 429 when the sender is over the hourly limit', async () => {
    const { service, mailer, meetingTrail } = setup({ allowed: false });
    const error = await service.send(request).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(HttpException);
    expect((error as HttpException).getStatus()).toBe(HttpStatus.TOO_MANY_REQUESTS);
    expect(mailer.send).not.toHaveBeenCalled();
    expect(meetingTrail.insertEmailShares).not.toHaveBeenCalled();
  });

  it('still reports success when the trail write fails after sending', async () => {
    const { service, meetingTrail } = setup();
    meetingTrail.insertEmailShares.mockRejectedValueOnce(new Error('db down'));
    await expect(service.send(request)).resolves.toEqual({ success: true, sent: 2 });
  });
});
