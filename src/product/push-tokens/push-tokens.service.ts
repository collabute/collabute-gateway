import { Injectable, Logger } from '@nestjs/common';
import { and, eq } from 'drizzle-orm';
import { DrizzleService } from '@/database/drizzle.service';
import { pushToken } from '@/database/schema';

interface UpsertInput {
  userId: string;
  token: string;
  platform: 'ios' | 'android';
  bundleId: string;
  appVersion?: string;
}

interface DeleteInput {
  userId: string;
  token: string;
}

@Injectable()
export class PushTokensService {
  private readonly logger = new Logger(PushTokensService.name);

  constructor(private readonly drizzle: DrizzleService) {}

  /**
   * Upsert by `token`. If a token was previously registered to a different
   * user (e.g. device re-provisioned under a new account), it is rebound to
   * the current user.
   */
  async upsert(input: UpsertInput): Promise<void> {
    const { userId, token, platform, bundleId, appVersion } = input;

    const existing = await this.drizzle.db
      .select({ id: pushToken.id, userId: pushToken.userId })
      .from(pushToken)
      .where(eq(pushToken.token, token))
      .limit(1);

    if (existing.length > 0) {
      await this.drizzle.db
        .update(pushToken)
        .set({ userId, platform, bundleId, appVersion })
        .where(eq(pushToken.token, token));
      this.logger.log(`Push token rebound: user ${userId} platform ${platform}`);
      return;
    }

    await this.drizzle.db.insert(pushToken).values({
      userId,
      token,
      platform,
      bundleId,
      appVersion,
    });
    this.logger.log(`Push token registered: user ${userId} platform ${platform}`);
  }

  async delete(input: DeleteInput): Promise<void> {
    await this.drizzle.db
      .delete(pushToken)
      .where(and(eq(pushToken.userId, input.userId), eq(pushToken.token, input.token)));
  }

  /** Used later by the APNs/FCM producer. */
  async tokensFor(userId: string): Promise<Array<{ token: string; platform: string }>> {
    return this.drizzle.db
      .select({ token: pushToken.token, platform: pushToken.platform })
      .from(pushToken)
      .where(eq(pushToken.userId, userId));
  }
}
