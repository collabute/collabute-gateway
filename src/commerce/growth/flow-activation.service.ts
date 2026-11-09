import { Injectable, Logger } from '@nestjs/common';
import { and, eq, gte, isNull, sql } from 'drizzle-orm';
import { RedisService } from '@/core/redis/redis.service';
import { DrizzleService } from '@/database/drizzle.service';
import { flowActivation } from '@/database/schema';
import { AffiliatesService } from '@/commerce/affiliates/affiliates.service';
import { ReferralService } from '@/commerce/referral/referral.service';
import {
  FLOW_ACTIVATION_WORDS,
  countableWords,
  flowSttKey,
  type FlowProgress,
  type RecordFlowWordsInput,
} from './flow-activation';

/**
 * Lifetime Flow words per user. When a user first reaches FLOW_ACTIVATION_WORDS,
 * their referral (both people get a month of Pro) and affiliate bounty unlock.
 */
@Injectable()
export class FlowActivationService {
  private readonly logger = new Logger(FlowActivationService.name);

  constructor(
    private readonly drizzle: DrizzleService,
    private readonly redis: RedisService,
    private readonly referralService: ReferralService,
    private readonly affiliatesService: AffiliatesService,
  ) {}

  async getProgress(userId: string): Promise<FlowProgress> {
    const [row] = await this.drizzle.db
      .select()
      .from(flowActivation)
      .where(eq(flowActivation.userId, userId))
      .limit(1);
    return {
      wordsTotal: row?.wordsTotal ?? 0,
      goal: FLOW_ACTIVATION_WORDS,
      activated: Boolean(row?.activatedAt),
    };
  }

  async recordWords(userId: string, input: RecordFlowWordsInput): Promise<FlowProgress> {
    const words = (await this.spendTranscriptionCredit(userId)) ? countableWords(input) : 0;
    if (words <= 0) return this.getProgress(userId);

    const [row] = await this.drizzle.db
      .insert(flowActivation)
      .values({ userId, wordsTotal: words })
      .onConflictDoUpdate({
        target: flowActivation.userId,
        set: {
          wordsTotal: sql`${flowActivation.wordsTotal} + ${words}`,
          updatedAt: new Date(),
        },
      })
      .returning();

    let activated = Boolean(row.activatedAt);
    if (!activated && row.wordsTotal >= FLOW_ACTIVATION_WORDS) {
      activated = await this.activate(userId);
    }
    return { wordsTotal: row.wordsTotal, goal: FLOW_ACTIVATION_WORDS, activated };
  }

  /** Sets activated_at once (the update only wins for one caller), then unlocks the rewards. */
  private async activate(userId: string): Promise<boolean> {
    const activatedAt = new Date();
    const [won] = await this.drizzle.db
      .update(flowActivation)
      .set({ activatedAt })
      .where(
        and(
          eq(flowActivation.userId, userId),
          isNull(flowActivation.activatedAt),
          gte(flowActivation.wordsTotal, FLOW_ACTIVATION_WORDS),
        ),
      )
      .returning({ userId: flowActivation.userId });
    if (!won) return true;

    this.logger.log(`User ${userId} reached ${FLOW_ACTIVATION_WORDS} Flow words`);
    await Promise.all([
      this.referralService.activateReferral(userId).catch((error: unknown) => {
        this.logger.error(`Referral activation failed for ${userId}: ${String(error)}`);
      }),
      this.affiliatesService.recordActivationBounty(userId, activatedAt).catch((error: unknown) => {
        this.logger.error(`Affiliate bounty failed for ${userId}: ${String(error)}`);
      }),
    ]);
    return true;
  }

  /**
   * A take only counts if the gateway issued this user a transcription token for
   * it (one credit per token). Without Redis nothing counts: we can't tell real
   * dictation from an invented report, and rewards pay real money.
   */
  private async spendTranscriptionCredit(userId: string): Promise<boolean> {
    if (!this.redis.isAvailable()) return false;
    try {
      return await this.redis.takeCredit(flowSttKey(userId));
    } catch {
      return false;
    }
  }
}
