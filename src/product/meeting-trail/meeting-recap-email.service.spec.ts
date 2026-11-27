import {
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { PgDialect } from 'drizzle-orm/pg-core';
import type { RequestUser } from '@/identity/session/types';
import {
  MeetingRecapEmailService,
  RECAP_ORG_RECIPIENTS_PER_DAY,
  RECAP_RECIPIENTS_PER_HOUR,
  RECAP_SENDS_PER_HOUR,
} from './meeting-recap-email.service';
import { meetingShareLinksReadModel } from './meeting-share-links.read-model';

const user = {
  id: 'user_1',
  email: 'Dana@Acme.com',
  name: 'Dana Reyes',
  emailVerified: true,
  membership: { role: 'member' },
} as unknown as RequestUser;

const ownMeeting = {
  id: 'meeting_1',
  title: 'Weekly sync',
  createdBy: 'user_1',
  accessible: true,
  participant: true,
};

type Limit = { allowed: boolean; count: number; retryAfterSeconds: number };
const allow: Limit = { allowed: true, count: 1, retryAfterSeconds: 0 };
const deny = (retryAfterSeconds: number): Limit => ({
  allowed: false,
  count: 999,
  retryAfterSeconds,
});

interface Options {
  meeting?: Partial<typeof ownMeeting> | null;
  /** Rows the meeting_shares query returns (it filters revoked and expired links). */
  shares?: { token: string }[];
  limits?: Partial<Record<'sends' | 'recipients' | 'org-recipients', Limit>>;
  config?: Record<string, string | undefined>;
}

function setup(options: Options = {}) {
  const meetingRow = options.meeting === null ? undefined : { ...ownMeeting, ...options.meeting };
  const shareWheres: unknown[] = [];
  const select = jest.fn(() => {
    let table: unknown;
    const builder: Record<string, unknown> = {};
    builder.from = (from: unknown) => {
      table = from;
      return builder;
    };
    builder.where = (where: unknown) => {
      if (table === meetingShareLinksReadModel) shareWheres.push(where);
      return builder;
    };
    builder.orderBy = () => builder;
    builder.limit = async () =>
      table === meetingShareLinksReadModel
        ? (options.shares ?? [])
        : meetingRow
          ? [meetingRow]
          : [];
    return builder;
  });
  const drizzle = { db: { select } };

  let messageCount = 0;
  const mailer = {
    isConfigured: () => true,
    send: jest.fn(async (_message: { to: string[] }) => ({ messageId: `ses_${++messageCount}` })),
  };
  const redis = {
    isAvailable: () => true,
    consumeFixedWindow: jest.fn(async (key: string) => {
      const kind = /^meeting-recap:([a-z-]+):/.exec(key)?.[1] as
        | 'sends'
        | 'recipients'
        | 'org-recipients';
      return options.limits?.[kind] ?? allow;
    }),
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
  return { service, mailer, redis, meetingTrail, select, shareWheres };
}

const request = {
  meetingId: 'meeting_1',
  organizationId: 'org_1',
  user,
  to: ['sam@acme.com', 'lee@acme.com'],
  message: '## Decisions\n- Ship it',
  includeLink: false,
};

type SentMessage = { to: string[]; text: string; react: unknown };
const sentMessages = (mailer: { send: jest.Mock }) =>
  mailer.send.mock.calls.map((call) => (call as unknown[])[0] as SentMessage);

describe('MeetingRecapEmailService', () => {
  it('sends one branded email per recipient and records a share for each', async () => {
    const { service, mailer, redis, meetingTrail } = setup();

    await expect(service.send(request)).resolves.toEqual({ success: true, sent: 2, failed: [] });

    expect(mailer.send).toHaveBeenCalledTimes(2);
    expect(sentMessages(mailer).map((message) => message.to)).toEqual([
      ['sam@acme.com'],
      ['lee@acme.com'],
    ]);
    expect(mailer.send).toHaveBeenCalledWith(
      expect.objectContaining({
        from: '"Dana Reyes via Collabute" <team@collabute.ai>',
        replyTo: 'Dana@Acme.com',
        subject: 'Recap: Weekly sync',
        tags: [{ name: 'kind', value: 'meeting_recap' }],
        template: 'meeting-recap',
        userId: 'user_1',
        organizationId: 'org_1',
      }),
    );
    expect(sentMessages(mailer)[0].react).toBeDefined();
    expect(sentMessages(mailer)[0].text).not.toContain('Open meeting notes');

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
    expect(redis.consumeFixedWindow).toHaveBeenCalledWith(
      expect.stringMatching(/^meeting-recap:org-recipients:/),
      RECAP_ORG_RECIPIENTS_PER_DAY,
      86_400,
      2,
    );
    expect(meetingTrail.insertEmailShares).toHaveBeenCalledWith({
      meetingId: 'meeting_1',
      organizationId: 'org_1',
      userId: 'user_1',
      recipients: [
        { address: 'sam@acme.com', externalRef: 'ses_1' },
        { address: 'lee@acme.com', externalRef: 'ses_2' },
      ],
    });
  });

  it('sends to many recipients in batches of five', async () => {
    const { service, mailer } = setup();
    let inFlight = 0;
    let peak = 0;
    mailer.send.mockImplementation(async () => {
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      await new Promise((resolve) => setImmediate(resolve));
      inFlight -= 1;
      return { messageId: 'ses' };
    });
    const to = Array.from({ length: 12 }, (_, i) => `p${i}@acme.com`);

    await expect(service.send({ ...request, to })).resolves.toMatchObject({ sent: 12 });
    expect(peak).toBe(5);
    expect(sentMessages(mailer).every((message) => message.to.length === 1)).toBe(true);
  });

  describe('includeLink', () => {
    it('adds the active share link built from its token', async () => {
      const { service, mailer, select } = setup({ shares: [{ token: 'tok_1' }] });

      await service.send({ ...request, includeLink: true });

      expect(select).toHaveBeenCalledTimes(2);
      expect(sentMessages(mailer)[0].text).toContain(
        'Open meeting notes: https://collabute.ai/share/tok_1',
      );
    });

    it('builds the link from SHARE_BASE_URL when set', async () => {
      const { service, mailer } = setup({
        shares: [{ token: 'tok_1' }],
        config: { SHARE_BASE_URL: 'https://app.collabute.ai/s' },
      });
      await service.send({ ...request, includeLink: true });
      expect(sentMessages(mailer)[0].text).toContain(
        'Open meeting notes: https://app.collabute.ai/s/tok_1',
      );
    });

    it('returns 409 RECAP_LINK_MISSING without an active link, before charging the limiter', async () => {
      const { service, mailer, redis } = setup({ shares: [] });
      const error = await service.send({ ...request, includeLink: true }).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(ConflictException);
      expect((error as HttpException).getResponse()).toMatchObject({ code: 'RECAP_LINK_MISSING' });
      expect(mailer.send).not.toHaveBeenCalled();
      expect(redis.consumeFixedWindow).not.toHaveBeenCalled();
    });

    it('only looks at links in the org that are not revoked or expired', async () => {
      const { service, shareWheres } = setup({ shares: [{ token: 'tok_1' }] });
      await service.send({ ...request, includeLink: true });

      expect(shareWheres).toHaveLength(1);
      const query = new PgDialect().sqlToQuery(shareWheres[0] as never);
      expect(query.sql).toContain('"meeting_shares"."meeting_id" = $1');
      expect(query.sql).toContain('"meeting_shares"."organization_id" = $2');
      expect(query.sql).toContain('"meeting_shares"."revoked_at" is null');
      expect(query.sql).toContain('"meeting_shares"."expires_at" > $3');
      expect(query.params.slice(0, 2)).toEqual(['meeting_1', 'org_1']);
      expect(new Date(query.params[2] as string).getTime()).toBeLessThanOrEqual(Date.now());
    });

    it('never looks up a link when includeLink is false', async () => {
      const { service, select } = setup({ shares: [{ token: 'tok_1' }] });
      await service.send(request);
      expect(select).toHaveBeenCalledTimes(1);
    });
  });

  it('reports recipients that failed and records only the ones sent', async () => {
    const { service, mailer, meetingTrail } = setup();
    mailer.send.mockImplementation(async (message: { to: string[] }) => {
      if (message.to[0] === 'lee@acme.com') throw new Error('bounced');
      return { messageId: 'ses_ok' };
    });

    await expect(service.send(request)).resolves.toEqual({
      success: true,
      sent: 1,
      failed: ['lee@acme.com'],
    });
    expect(meetingTrail.insertEmailShares).toHaveBeenCalledWith(
      expect.objectContaining({ recipients: [{ address: 'sam@acme.com', externalRef: 'ses_ok' }] }),
    );
  });

  it('returns 503 RECAP_EMAIL_SEND_FAILED when every send fails', async () => {
    const { service, mailer, meetingTrail } = setup();
    mailer.send.mockRejectedValue(new Error('ses down'));
    const error = await service.send(request).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ServiceUnavailableException);
    expect((error as HttpException).getResponse()).toMatchObject({
      code: 'RECAP_EMAIL_SEND_FAILED',
    });
    expect(meetingTrail.insertEmailShares).not.toHaveBeenCalled();
  });

  it('returns 403 EMAIL_NOT_VERIFIED for an unverified sender, before anything else', async () => {
    const { service, mailer, redis, select } = setup();
    const unverified = { ...user, emailVerified: false } as RequestUser;
    const error = await service.send({ ...request, user: unverified }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ForbiddenException);
    expect((error as HttpException).getResponse()).toMatchObject({ code: 'EMAIL_NOT_VERIFIED' });
    expect(select).not.toHaveBeenCalled();
    expect(redis.consumeFixedWindow).not.toHaveBeenCalled();
    expect(mailer.send).not.toHaveBeenCalled();
  });

  it('returns 404 when the meeting is missing or not visible', async () => {
    for (const meeting of [null, { accessible: false }]) {
      const { service, mailer, redis } = setup({ meeting });
      await expect(service.send(request)).rejects.toBeInstanceOf(NotFoundException);
      expect(mailer.send).not.toHaveBeenCalled();
      expect(redis.consumeFixedWindow).not.toHaveBeenCalled();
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
      failed: [],
    });
  });

  describe('rate limits', () => {
    const rejection = async (limits: Options['limits']) => {
      const context = setup({ limits });
      const error = await context.service.send(request).catch((e: unknown) => e);
      return { ...context, error: error as HttpException };
    };

    it('does not charge recipient quota when the send count is over', async () => {
      const { error, redis, mailer } = await rejection({ sends: deny(300) });
      expect(error.getStatus()).toBe(HttpStatus.TOO_MANY_REQUESTS);
      expect(error.getResponse()).toEqual({
        code: 'RECAP_EMAIL_RATE_LIMITED',
        message: expect.any(String),
        details: { retryAfterSeconds: 300 },
      });
      expect(redis.consumeFixedWindow).toHaveBeenCalledTimes(1);
      expect(mailer.send).not.toHaveBeenCalled();
    });

    it('returns 429 when the sender is over the hourly recipient limit', async () => {
      const { error, mailer, meetingTrail } = await rejection({ recipients: deny(120) });
      expect(error.getStatus()).toBe(HttpStatus.TOO_MANY_REQUESTS);
      expect(mailer.send).not.toHaveBeenCalled();
      expect(meetingTrail.insertEmailShares).not.toHaveBeenCalled();
    });

    it('returns 429 when the workspace is over its daily recipient cap', async () => {
      const { error, mailer } = await rejection({ 'org-recipients': deny(40_000) });
      expect(error.getStatus()).toBe(HttpStatus.TOO_MANY_REQUESTS);
      expect(error.getResponse()).toMatchObject({ details: { retryAfterSeconds: 40_000 } });
      expect(mailer.send).not.toHaveBeenCalled();
    });

    it('returns 503 RATE_LIMIT_UNAVAILABLE in production when Redis fails', async () => {
      const { service, redis, mailer } = setup();
      redis.consumeFixedWindow.mockRejectedValueOnce(new Error('redis down'));
      const error = await service.send(request).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(ServiceUnavailableException);
      expect((error as HttpException).getResponse()).toMatchObject({
        code: 'RATE_LIMIT_UNAVAILABLE',
      });
      expect(mailer.send).not.toHaveBeenCalled();
    });
  });

  it('returns 503 EMAIL_NOT_CONFIGURED without a from address', async () => {
    const { service, redis } = setup({ config: { EMAIL_FROM_ADDRESS: undefined } });
    const error = await service.send(request).catch((e: unknown) => e);
    expect((error as HttpException).getResponse()).toMatchObject({ code: 'EMAIL_NOT_CONFIGURED' });
    expect(redis.consumeFixedWindow).not.toHaveBeenCalled();
  });

  it('still reports success when the trail write fails after sending', async () => {
    const { service, meetingTrail } = setup();
    meetingTrail.insertEmailShares.mockRejectedValueOnce(new Error('db down'));
    await expect(service.send(request)).resolves.toEqual({ success: true, sent: 2, failed: [] });
  });
});
