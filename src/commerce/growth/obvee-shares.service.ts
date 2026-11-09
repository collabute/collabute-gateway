import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { and, asc, desc, eq, isNull, lte, sql } from 'drizzle-orm';
import { ConfigService } from '@/core/config/config.service';
import { DrizzleService } from '@/database/drizzle.service';
import { agentJobs, homeChatMessages, obveeShares, user } from '@/database/schema';
import {
  OBVEE_SHARE_TOKEN_PATTERN,
  answerSourceId,
  clipBody,
  sameAnswer,
  newShareToken,
  shareTitle,
  type CreateObveeShareInput,
  type PublicObveeShare,
} from './obvee-shares';

/**
 * Share an Obvee answer or finished task by link. The link shows a snapshot
 * with no login, like a shared Granola note, so whoever gets it sees Obvee work.
 */
@Injectable()
export class ObveeSharesService {
  private readonly logger = new Logger(ObveeSharesService.name);

  constructor(
    private readonly drizzle: DrizzleService,
    private readonly configService: ConfigService,
  ) {}

  async create(userId: string, input: CreateObveeShareInput): Promise<{ token: string; url: string }> {
    const snapshot =
      input.kind === 'answer'
        ? await this.answerSnapshot(userId, input.conversationId, input.text)
        : await this.taskSnapshot(userId, input.sourceId);

    const [existing] = await this.drizzle.db
      .select({ id: obveeShares.id })
      .from(obveeShares)
      .where(
        and(
          eq(obveeShares.userId, userId),
          eq(obveeShares.kind, input.kind),
          eq(obveeShares.sourceId, snapshot.sourceId),
          isNull(obveeShares.revokedAt),
        ),
      )
      .limit(1);
    if (existing) return { token: existing.id, url: this.url(existing.id) };

    const [author] = await this.drizzle.db
      .select({ name: user.name })
      .from(user)
      .where(eq(user.id, userId))
      .limit(1);

    const token = newShareToken();
    await this.drizzle.db.insert(obveeShares).values({
      id: token,
      userId,
      kind: input.kind,
      authorName: author?.name?.trim().split(/\s+/)[0] || null,
      ...snapshot,
    });
    this.logger.log(`User ${userId} shared ${input.kind} ${snapshot.sourceId}`);
    return { token, url: this.url(token) };
  }

  async revoke(userId: string, token: string): Promise<{ success: boolean }> {
    const revoked = await this.drizzle.db
      .update(obveeShares)
      .set({ revokedAt: new Date() })
      .where(and(eq(obveeShares.id, token), eq(obveeShares.userId, userId), isNull(obveeShares.revokedAt)))
      .returning({ id: obveeShares.id });
    return { success: revoked.length > 0 };
  }

  async getPublic(token: string): Promise<PublicObveeShare> {
    if (!OBVEE_SHARE_TOKEN_PATTERN.test(token)) throw new NotFoundException();
    const [row] = await this.drizzle.db
      .select({ share: obveeShares, referralCode: user.referralCode })
      .from(obveeShares)
      .innerJoin(user, eq(user.id, obveeShares.userId))
      .where(and(eq(obveeShares.id, token), isNull(obveeShares.revokedAt)))
      .limit(1);
    if (!row) throw new NotFoundException();

    void this.drizzle.db
      .update(obveeShares)
      .set({ views: sql`${obveeShares.views} + 1` })
      .where(eq(obveeShares.id, token))
      .catch(() => undefined);

    return {
      kind: row.share.kind,
      title: row.share.title,
      ask: row.share.ask,
      body: row.share.body,
      authorName: row.share.authorName,
      referralCode: row.referralCode ?? null,
      createdAt: row.share.createdAt.toISOString(),
    };
  }

  /** One of the user's own saved answers in that chat, with the question before it. */
  private async answerSnapshot(userId: string, conversationId: string, shown: string) {
    const answers = await this.drizzle.db
      .select()
      .from(homeChatMessages)
      .where(
        and(
          eq(homeChatMessages.sessionId, conversationId),
          eq(homeChatMessages.userId, userId),
          eq(homeChatMessages.role, 'assistant'),
        ),
      )
      .orderBy(desc(homeChatMessages.createdAt))
      .limit(50);
    const answer = answers.find((row) => sameAnswer(row.content, shown));
    if (!answer) throw new NotFoundException('That answer is not saved yet. Try again in a moment.');

    const [question] = await this.drizzle.db
      .select({ content: homeChatMessages.content })
      .from(homeChatMessages)
      .where(
        and(
          eq(homeChatMessages.sessionId, answer.sessionId),
          eq(homeChatMessages.role, 'user'),
          lte(homeChatMessages.createdAt, answer.createdAt),
        ),
      )
      .orderBy(desc(homeChatMessages.createdAt), asc(homeChatMessages.id))
      .limit(1);

    const ask = question?.content.trim() || null;
    return {
      sourceId: answerSourceId(conversationId, answer.content),
      title: shareTitle(ask ?? '', 'An answer from Obvee'),
      ask: ask ? clipBody(ask) : null,
      body: clipBody(answer.content),
    };
  }

  /** A finished background task the user ran: its title and result, not the agent's working. */
  private async taskSnapshot(userId: string, jobId: string) {
    const [job] = await this.drizzle.db
      .select()
      .from(agentJobs)
      .where(and(eq(agentJobs.id, jobId), eq(agentJobs.userId, userId), eq(agentJobs.status, 'done')))
      .limit(1);
    const text = job?.result?.text?.trim() || job?.detail?.trim();
    if (!job || !text) throw new NotFoundException('Only finished tasks can be shared.');
    return {
      sourceId: job.id,
      title: shareTitle(job.title, 'A task Obvee finished'),
      ask: null,
      body: clipBody(text),
    };
  }

  private url(token: string): string {
    return `${this.configService.get('LANDING_URL')}/s/${token}`;
  }
}
