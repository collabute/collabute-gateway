import { Injectable } from '@nestjs/common';
import { eq, sql } from 'drizzle-orm';
import { EntitlementService } from '@/commerce/billing/entitlement.service';
import { DrizzleService } from '@/database/drizzle.service';
import { userDictationUsage } from '@/database/schema/billing';
import type { RequestUser } from '@/identity/session/types';
import {
  countDictationWords,
  decideDictationAllowance,
  dictationPeriod,
  type DictationAllowance,
} from './dictation-quota';

const sqlOrNumber = sql<number>;
const sqlOrDate = sql<Date>;

@Injectable()
export class DictationQuotaService {
  constructor(
    private readonly drizzle: DrizzleService,
    private readonly entitlement: EntitlementService,
  ) {}

  allowance(user: RequestUser): Promise<DictationAllowance> {
    return this.resolve(user, 0);
  }

  async record(user: RequestUser, transcript: string): Promise<DictationAllowance> {
    return this.resolve(user, countDictationWords(transcript));
  }

  private async resolve(user: RequestUser, wordsToAdd: number): Promise<DictationAllowance> {
    const organizationId = user.activeOrganizationId ?? user.membership?.organizationId ?? null;
    if (!organizationId) {
      return decideDictationAllowance({ tier: 'free', paymentBlocked: false, wordsUsed: 2_000 });
    }

    const entitlement = await this.entitlement.getEntitlement(organizationId);
    const paymentBlocked = entitlement.gates.reason === 'PAST_DUE';
    if (paymentBlocked || entitlement.currentTier !== 'free') {
      return decideDictationAllowance({
        tier: entitlement.currentTier,
        paymentBlocked,
        wordsUsed: 0,
      });
    }

    const wordsUsed =
      wordsToAdd > 0 ? await this.addWords(user.id, wordsToAdd) : await this.wordsUsed(user.id);
    return decideDictationAllowance({ tier: 'free', paymentBlocked: false, wordsUsed });
  }

  private async wordsUsed(userId: string, now = new Date()): Promise<number> {
    const [row] = await this.drizzle.db
      .select({
        wordsUsed: userDictationUsage.wordsUsed,
        periodEnd: userDictationUsage.periodEnd,
      })
      .from(userDictationUsage)
      .where(eq(userDictationUsage.userId, userId))
      .limit(1);

    if (!row || row.periodEnd <= now) return 0;
    return row.wordsUsed;
  }

  private async addWords(userId: string, words: number, now = new Date()): Promise<number> {
    const { periodStart, periodEnd } = dictationPeriod(now);
    const [row] = await this.drizzle.db
      .insert(userDictationUsage)
      .values({ userId, wordsUsed: words, periodStart, periodEnd, updatedAt: now })
      .onConflictDoUpdate({
        target: userDictationUsage.userId,
        set: {
          wordsUsed: sqlOrNumber`
            CASE
              WHEN ${userDictationUsage.periodEnd} <= ${now} THEN ${words}
              ELSE ${userDictationUsage.wordsUsed} + ${words}
            END
          `,
          periodStart: sqlOrDate`
            CASE
              WHEN ${userDictationUsage.periodEnd} <= ${now} THEN ${periodStart}
              ELSE ${userDictationUsage.periodStart}
            END
          `,
          periodEnd: sqlOrDate`
            CASE
              WHEN ${userDictationUsage.periodEnd} <= ${now} THEN ${periodEnd}
              ELSE ${userDictationUsage.periodEnd}
            END
          `,
          updatedAt: now,
        },
      })
      .returning({ wordsUsed: userDictationUsage.wordsUsed });

    return row?.wordsUsed ?? words;
  }
}
