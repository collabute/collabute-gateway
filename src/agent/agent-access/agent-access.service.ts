import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { and, desc, eq, gt, inArray, isNull } from 'drizzle-orm';
import { DrizzleService } from '@/database/drizzle.service';
import {
  agentAccessTokens,
  mcpOauthAccessTokens,
  mcpOauthGrants,
  mcpOauthRefreshTokens,
} from '@/database/schema';

export interface McpConnection {
  id: string;
  clientId: string;
  clientName: string | null;
  scopes: string[];
  grantedAt: Date;
  lastUsedAt: Date | null;
}

/**
 * Revokes the credentials that let tools act for a user outside a browser
 * session: API keys (personal access tokens) and MCP OAuth grants.
 */
@Injectable()
export class AgentAccessService {
  private readonly logger = new Logger(AgentAccessService.name);

  constructor(private readonly drizzle: DrizzleService) {}

  /** Apps connected over MCP that can still get an access token. */
  async listMcpConnections(userId: string, organizationId: string): Promise<McpConnection[]> {
    const grants = await this.drizzle.db
      .select({
        id: mcpOauthGrants.id,
        clientId: mcpOauthGrants.clientId,
        clientName: mcpOauthGrants.clientName,
        scopes: mcpOauthGrants.scopes,
        grantedAt: mcpOauthGrants.grantedAt,
        lastUsedAt: mcpOauthGrants.lastUsedAt,
      })
      .from(mcpOauthGrants)
      .where(
        and(
          eq(mcpOauthGrants.userId, userId),
          eq(mcpOauthGrants.organizationId, organizationId),
          isNull(mcpOauthGrants.revokedAt),
        ),
      )
      .orderBy(desc(mcpOauthGrants.grantedAt));

    if (grants.length === 0) return [];

    const grantIds = grants.map((grant) => grant.id);
    const now = new Date();
    const [refreshRows, accessRows] = await Promise.all([
      this.drizzle.db
        .select({ grantId: mcpOauthRefreshTokens.grantId })
        .from(mcpOauthRefreshTokens)
        .where(
          and(
            inArray(mcpOauthRefreshTokens.grantId, grantIds),
            gt(mcpOauthRefreshTokens.expiresAt, now),
          ),
        ),
      this.drizzle.db
        .select({ grantId: mcpOauthAccessTokens.grantId })
        .from(mcpOauthAccessTokens)
        .where(
          and(
            inArray(mcpOauthAccessTokens.grantId, grantIds),
            isNull(mcpOauthAccessTokens.revokedAt),
            gt(mcpOauthAccessTokens.expiresAt, now),
          ),
        ),
    ]);

    const live = new Set<string>();
    for (const row of [...refreshRows, ...accessRows]) {
      if (row.grantId) live.add(row.grantId);
    }

    return grants.filter((grant) => live.has(grant.id));
  }

  /** Disconnects one MCP app: the grant and every token issued under it. */
  async revokeMcpConnection(
    grantId: string,
    userId: string,
    organizationId: string,
  ): Promise<void> {
    const [grant] = await this.drizzle.db
      .select({ id: mcpOauthGrants.id, clientId: mcpOauthGrants.clientId })
      .from(mcpOauthGrants)
      .where(
        and(
          eq(mcpOauthGrants.id, grantId),
          eq(mcpOauthGrants.userId, userId),
          eq(mcpOauthGrants.organizationId, organizationId),
        ),
      )
      .limit(1);

    if (!grant) {
      throw new NotFoundException(`Connection ${grantId} not found`);
    }

    const now = new Date();
    await this.drizzle.db
      .update(mcpOauthGrants)
      .set({ revokedAt: now })
      .where(and(eq(mcpOauthGrants.id, grant.id), isNull(mcpOauthGrants.revokedAt)));
    await this.drizzle.db
      .update(mcpOauthAccessTokens)
      .set({ revokedAt: now })
      .where(
        and(eq(mcpOauthAccessTokens.grantId, grant.id), isNull(mcpOauthAccessTokens.revokedAt)),
      );
    await this.drizzle.db
      .update(mcpOauthRefreshTokens)
      .set({ revokedAt: now })
      .where(
        and(eq(mcpOauthRefreshTokens.grantId, grant.id), isNull(mcpOauthRefreshTokens.revokedAt)),
      );
    // Older refresh tokens were stored without a grant. Revoke the same app's
    // ones too, or refreshing one would open a new grant.
    await this.drizzle.db
      .update(mcpOauthRefreshTokens)
      .set({ revokedAt: now })
      .where(
        and(
          isNull(mcpOauthRefreshTokens.grantId),
          eq(mcpOauthRefreshTokens.userId, userId),
          eq(mcpOauthRefreshTokens.organizationId, organizationId),
          eq(mcpOauthRefreshTokens.clientId, grant.clientId),
          isNull(mcpOauthRefreshTokens.revokedAt),
        ),
      );

    this.logger.log(`Revoked MCP connection ${grant.id} for user ${userId}`);
  }

  /**
   * Revokes every API key and MCP grant a user holds in an organization.
   * Called when they are removed from it.
   */
  async revokeAllForMember(userId: string, organizationId: string): Promise<void> {
    const now = new Date();

    await this.drizzle.db
      .update(agentAccessTokens)
      .set({ revokedAt: now })
      .where(
        and(
          eq(agentAccessTokens.userId, userId),
          eq(agentAccessTokens.organizationId, organizationId),
          isNull(agentAccessTokens.revokedAt),
        ),
      );
    await this.drizzle.db
      .update(mcpOauthGrants)
      .set({ revokedAt: now })
      .where(
        and(
          eq(mcpOauthGrants.userId, userId),
          eq(mcpOauthGrants.organizationId, organizationId),
          isNull(mcpOauthGrants.revokedAt),
        ),
      );
    await this.drizzle.db
      .update(mcpOauthAccessTokens)
      .set({ revokedAt: now })
      .where(
        and(
          eq(mcpOauthAccessTokens.userId, userId),
          eq(mcpOauthAccessTokens.organizationId, organizationId),
          isNull(mcpOauthAccessTokens.revokedAt),
        ),
      );
    await this.drizzle.db
      .update(mcpOauthRefreshTokens)
      .set({ revokedAt: now })
      .where(
        and(
          eq(mcpOauthRefreshTokens.userId, userId),
          eq(mcpOauthRefreshTokens.organizationId, organizationId),
          isNull(mcpOauthRefreshTokens.revokedAt),
        ),
      );

    this.logger.log(`Revoked API keys and MCP access for user ${userId} in org ${organizationId}`);
  }
}
