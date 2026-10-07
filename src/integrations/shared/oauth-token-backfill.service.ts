import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { and, eq, isNull } from 'drizzle-orm';
import { TokenEncryptionService } from '@/core/common/services/token-encryption.service';
import { DrizzleService } from '@/database/drizzle.service';
import { feedbackIntegrations, googleOAuthTokens, microsoftOAuthTokens } from '@/database/schema';

type TokenTable = typeof googleOAuthTokens | typeof microsoftOAuthTokens | typeof feedbackIntegrations;

/**
 * Encrypts OAuth tokens that were stored as plaintext before these tables were
 * encrypted at the application layer. Safe to run on every replica and every
 * boot: rows already encrypted are skipped, and each update only applies if the
 * row still holds the plaintext it read.
 */
@Injectable()
export class OAuthTokenBackfillService implements OnApplicationBootstrap {
  private readonly logger = new Logger(OAuthTokenBackfillService.name);

  constructor(
    private readonly drizzle: DrizzleService,
    private readonly tokenEncryption: TokenEncryptionService,
  ) {}

  onApplicationBootstrap(): void {
    // Run in the background so a slow backfill never delays startup.
    void this.run().catch((error: unknown) => {
      this.logger.error({
        code: 'OAUTH_TOKEN_BACKFILL_FAILED',
        message: error instanceof Error ? error.message : String(error),
      });
    });
  }

  async run(): Promise<number> {
    let encrypted = 0;
    for (const table of [googleOAuthTokens, microsoftOAuthTokens, feedbackIntegrations]) {
      encrypted += await this.backfill(table);
    }
    if (encrypted > 0) {
      this.logger.log(`Encrypted ${encrypted} OAuth token rows stored as plaintext`);
    }
    return encrypted;
  }

  private async backfill(table: TokenTable): Promise<number> {
    const rows = await this.drizzle.db
      .select({ id: table.id, accessToken: table.accessToken, refreshToken: table.refreshToken })
      .from(table);

    let encrypted = 0;
    for (const row of rows) {
      const accessIsPlain = !this.tokenEncryption.isEncrypted(row.accessToken);
      const refreshIsPlain =
        row.refreshToken !== null && !this.tokenEncryption.isEncrypted(row.refreshToken);
      if (!accessIsPlain && !refreshIsPlain) continue;

      const updated = await this.drizzle.db
        .update(table)
        .set({
          ...(accessIsPlain && { accessToken: this.tokenEncryption.encrypt(row.accessToken) }),
          ...(refreshIsPlain &&
            row.refreshToken !== null && {
              refreshToken: this.tokenEncryption.encrypt(row.refreshToken),
            }),
        })
        .where(
          and(
            eq(table.id, row.id),
            eq(table.accessToken, row.accessToken),
            row.refreshToken === null
              ? isNull(table.refreshToken)
              : eq(table.refreshToken, row.refreshToken),
          ),
        )
        .returning({ id: table.id });
      encrypted += updated.length;
    }
    return encrypted;
  }
}
