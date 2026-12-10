import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { and, eq, gt, isNull } from 'drizzle-orm';
import { randomBytes, scryptSync, timingSafeEqual } from 'crypto';
import { DrizzleService } from '@/database/drizzle.service';
import { agentAccessTokens } from '@/database/schema';
import { MCP_CONNECTOR_PROVIDERS } from '@/integrations/mcp-connectors/mcp-connector-providers';

const DEFAULT_EXPIRY_DAYS = 90;
const MIN_EXPIRY_DAYS = 1;
const MAX_EXPIRY_DAYS = 365;

export const AGENT_TOKEN_SCOPES = [
  'memory:read',
  'memory:write',
  'meeting:read',
  'meeting:write',
  'linear:read',
  'linear:write',
  'calendar:read',
  'calendar:write',
  'gmail:read',
  'vercel:read',
  'github:read',
  'posthog:read',
  'notion:read',
  'notion:write',
  'write:propose',
  // Default-on (not in EXPLICIT_ONLY below): it only posts to the token owner's own inbox, rate limited.
  'notify:write',
  // Explicit-only: lets the holder mint short-lived speech-to-text tokens (paid usage).
  'voice:transcribe',
] as const;

export type AgentTokenScope = (typeof AGENT_TOKEN_SCOPES)[number];

/**
 * Scopes of integrations that were removed (Jira, and the Slack sync). Older
 * MCP clients and stored grants and refresh tokens still name them, because
 * they used to be granted by default, so they are dropped without an error
 * rather than rejected.
 */
export const RETIRED_AGENT_TOKEN_SCOPES: readonly string[] = ['jira:read', 'slack:read'];

/**
 * Scopes that must be asked for by name and are never part of a default
 * grant: each remote MCP connector's write scope (e.g. `linear:write` lets
 * the holder create and change issues in the user's own Linear account), and
 * `memory:write`, which lets the holder rewrite and delete the memories Flow
 * keeps about the user, and `voice:transcribe`, which lets the holder use the
 * workspace's paid speech-to-text. Default grants also go to third-party MCP clients.
 */
export const EXPLICIT_ONLY_AGENT_TOKEN_SCOPES: readonly AgentTokenScope[] = [
  ...new Set([
    ...MCP_CONNECTOR_PROVIDERS.map((provider) => provider.writeScope),
    'memory:write' as const,
    'voice:transcribe' as const,
  ]),
];

/**
 * Scopes granted when a PAT, MCP OAuth client or internal token request names
 * none. AGENT_TOKEN_SCOPES is what may be granted; this is what is granted
 * implicitly.
 */
export const DEFAULT_AGENT_TOKEN_SCOPES: readonly AgentTokenScope[] = AGENT_TOKEN_SCOPES.filter(
  (scope) => !EXPLICIT_ONLY_AGENT_TOKEN_SCOPES.includes(scope),
);

export interface CreateAgentTokenInput {
  name: string;
  scopes?: AgentTokenScope[];
  expiresInDays?: number;
}

export interface AgentTokenMetadata {
  id: string;
  name: string;
  tokenPrefix: string;
  scopes: AgentTokenScope[];
  lastUsedAt: Date | null;
  expiresAt: Date;
  createdAt: Date;
  revokedAt: Date | null;
  status: 'active' | 'expired' | 'revoked';
}

export interface CreatedAgentToken {
  token: string;
  metadata: AgentTokenMetadata;
}

export interface AuthenticatedAgentToken {
  tokenId: string;
  userId: string;
  organizationId: string;
  scopes: AgentTokenScope[];
}

@Injectable()
export class AgentTokensService {
  private readonly logger = new Logger(AgentTokensService.name);

  constructor(private readonly drizzle: DrizzleService) {}

  async createToken(
    userId: string,
    organizationId: string | null | undefined,
    input: CreateAgentTokenInput,
  ): Promise<CreatedAgentToken> {
    if (!organizationId) {
      throw new BadRequestException('User must belong to an organization');
    }

    const expiresInDays = input.expiresInDays ?? DEFAULT_EXPIRY_DAYS;
    if (expiresInDays < MIN_EXPIRY_DAYS || expiresInDays > MAX_EXPIRY_DAYS) {
      throw new BadRequestException(
        `expiresInDays must be between ${MIN_EXPIRY_DAYS} and ${MAX_EXPIRY_DAYS}`,
      );
    }

    const scopes = input.scopes?.length ? input.scopes : [...DEFAULT_AGENT_TOKEN_SCOPES];

    const prefix = this.generatePrefix();
    const secret = randomBytes(24).toString('base64url');
    const token = `${prefix}.${secret}`;
    const tokenHash = this.hashToken(token);
    const expiresAt = new Date(Date.now() + expiresInDays * 24 * 60 * 60 * 1000);

    const [created] = await this.drizzle.db
      .insert(agentAccessTokens)
      .values({
        tokenPrefix: prefix,
        tokenHash,
        name: input.name.trim(),
        scopes,
        expiresAt,
        organizationId,
        userId,
      })
      .returning();

    if (!created) {
      throw new BadRequestException('Failed to create token');
    }

    this.logger.log(`Created agent token ${created.id} for user ${userId}`);

    return {
      token,
      metadata: this.toMetadata(created),
    };
  }

  async listTokens(
    userId: string,
    organizationId: string | null | undefined,
  ): Promise<AgentTokenMetadata[]> {
    if (!organizationId) {
      throw new BadRequestException('User must belong to an organization');
    }

    const rows = await this.drizzle.db
      .select()
      .from(agentAccessTokens)
      .where(
        and(
          eq(agentAccessTokens.userId, userId),
          eq(agentAccessTokens.organizationId, organizationId),
        ),
      );

    return rows.map((row) => this.toMetadata(row));
  }

  async revokeToken(
    tokenId: string,
    userId: string,
    organizationId: string | null | undefined,
  ): Promise<void> {
    if (!organizationId) {
      throw new BadRequestException('User must belong to an organization');
    }

    const [existing] = await this.drizzle.db
      .select({
        id: agentAccessTokens.id,
      })
      .from(agentAccessTokens)
      .where(
        and(
          eq(agentAccessTokens.id, tokenId),
          eq(agentAccessTokens.userId, userId),
          eq(agentAccessTokens.organizationId, organizationId),
        ),
      )
      .limit(1);

    if (!existing) {
      throw new NotFoundException(`Token ${tokenId} not found`);
    }

    await this.drizzle.db
      .update(agentAccessTokens)
      .set({ revokedAt: new Date() })
      .where(eq(agentAccessTokens.id, tokenId));
  }

  async authenticateToken(token: string): Promise<AuthenticatedAgentToken> {
    const [prefix] = token.split('.', 1);
    if (!prefix || !prefix.startsWith('clbt_pat_')) {
      throw new UnauthorizedException('Invalid agent token format');
    }

    const [row] = await this.drizzle.db
      .select()
      .from(agentAccessTokens)
      .where(
        and(
          eq(agentAccessTokens.tokenPrefix, prefix),
          isNull(agentAccessTokens.revokedAt),
          gt(agentAccessTokens.expiresAt, new Date()),
        ),
      )
      .limit(1);

    if (!row || !this.verifyTokenHash(token, row.tokenHash)) {
      throw new UnauthorizedException('Invalid agent token');
    }

    await this.drizzle.db
      .update(agentAccessTokens)
      .set({ lastUsedAt: new Date() })
      .where(eq(agentAccessTokens.id, row.id));

    return {
      tokenId: row.id,
      userId: row.userId,
      organizationId: row.organizationId,
      scopes: row.scopes as AgentTokenScope[],
    };
  }

  private generatePrefix(): string {
    return `clbt_pat_${randomBytes(6).toString('hex')}`;
  }

  private hashToken(token: string): string {
    const salt = randomBytes(16).toString('base64url');
    const hash = scryptSync(token, salt, 64).toString('base64url');
    return `${salt}:${hash}`;
  }

  private verifyTokenHash(token: string, encoded: string): boolean {
    const [salt, expected] = encoded.split(':');
    if (!salt || !expected) return false;

    const actual = scryptSync(token, salt, 64).toString('base64url');
    const a = Buffer.from(actual);
    const b = Buffer.from(expected);
    if (a.length !== b.length) return false;
    return timingSafeEqual(a, b);
  }

  private toMetadata(row: typeof agentAccessTokens.$inferSelect): AgentTokenMetadata {
    const now = Date.now();
    const status: AgentTokenMetadata['status'] = row.revokedAt
      ? 'revoked'
      : row.expiresAt.getTime() <= now
        ? 'expired'
        : 'active';

    return {
      id: row.id,
      name: row.name,
      tokenPrefix: row.tokenPrefix,
      scopes: row.scopes as AgentTokenScope[],
      lastUsedAt: row.lastUsedAt,
      expiresAt: row.expiresAt,
      createdAt: row.createdAt,
      revokedAt: row.revokedAt,
      status,
    };
  }
}
