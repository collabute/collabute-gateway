import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { and, eq } from 'drizzle-orm';
import { TokenEncryptionService } from '@/core/common/services/token-encryption.service';
import { DrizzleService } from '@/database/drizzle.service';
import { codingAgentConnections } from '@/database/schema';
import {
  CODING_AGENT_LABELS,
  DEVIN_API_BASE,
  TEMBO_API_BASE,
  type CodingAgentConnectionStatus,
  type CodingAgentProviderId,
  type CodingAgentValidateResult,
} from './coding-agents.types';
import { DEVIN_NO_ORG_MESSAGE, devinOrgId, devinPrincipalName, type DevinSelf } from './devin-self';

const CURSOR_ME_URL = 'https://api.cursor.com/v1/me';
const TEMBO_SESSION_LIST_URL = `${TEMBO_API_BASE}/v1/sessions?limit=1`;
const DEVIN_SELF_URL = `${DEVIN_API_BASE}/v3/self`;

const disconnected = (provider: CodingAgentProviderId): CodingAgentConnectionStatus => ({
  connected: false,
  provider,
  displayName: null,
  validatedAt: null,
  lastError: null,
  isDefault: false,
});

@Injectable()
export class CodingAgentsService {
  private readonly logger = new Logger(CodingAgentsService.name);

  constructor(
    private readonly drizzle: DrizzleService,
    private readonly tokenEncryption: TokenEncryptionService,
  ) {}

  async getStatus(
    organizationId: string,
    provider: CodingAgentProviderId,
  ): Promise<CodingAgentConnectionStatus> {
    const row = await this.findConnection(organizationId, provider);
    if (!row) return disconnected(provider);

    return {
      connected: Boolean(row.validatedAt) && !row.lastError,
      provider,
      displayName: row.displayName,
      validatedAt: row.validatedAt?.toISOString() ?? null,
      lastError: row.lastError,
      isDefault: row.isDefault,
    };
  }

  async connect(
    organizationId: string,
    provider: CodingAgentProviderId,
    input: { apiKey: string; displayName?: string; isDefault?: boolean },
  ): Promise<CodingAgentConnectionStatus> {
    const validation = await this.validateKey(provider, input.apiKey);
    // Reject before writing: a mistyped replacement must not clobber a working key.
    if (!validation.valid) {
      throw new BadRequestException(validation.error ?? `Invalid ${provider} API key`);
    }

    const encryptedApiKey = this.tokenEncryption.encrypt(input.apiKey);
    const displayName = input.displayName ?? validation.displayName ?? this.defaultDisplayName(provider);
    const isDefault = input.isDefault ?? false;
    const now = new Date();

    if (isDefault) {
      await this.clearDefault(organizationId);
    }

    const existing = await this.findConnection(organizationId, provider);
    if (existing) {
      await this.drizzle.db
        .update(codingAgentConnections)
        .set({
          encryptedApiKey,
          displayName,
          validatedAt: now,
          lastError: null,
          isDefault: isDefault || existing.isDefault,
          updatedAt: now,
        })
        .where(eq(codingAgentConnections.id, existing.id));
    } else {
      await this.drizzle.db.insert(codingAgentConnections).values({
        organizationId,
        provider,
        encryptedApiKey,
        displayName,
        validatedAt: now,
        lastError: null,
        isDefault,
      });
    }

    return this.getStatus(organizationId, provider);
  }

  async disconnect(
    organizationId: string,
    provider: CodingAgentProviderId,
  ): Promise<{ success: true }> {
    await this.drizzle.db
      .delete(codingAgentConnections)
      .where(
        and(
          eq(codingAgentConnections.organizationId, organizationId),
          eq(codingAgentConnections.provider, provider),
        ),
      );
    return { success: true };
  }

  async validate(
    provider: CodingAgentProviderId,
    apiKey: string,
  ): Promise<CodingAgentValidateResult> {
    return this.validateKey(provider, apiKey);
  }

  async getConnection(organizationId: string, provider: CodingAgentProviderId) {
    return this.findConnection(organizationId, provider);
  }

  async validateStoredKey(
    organizationId: string,
    provider: CodingAgentProviderId,
  ): Promise<CodingAgentValidateResult> {
    const row = await this.findConnection(organizationId, provider);
    if (!row) {
      return { valid: false, displayName: null, error: `No ${provider} connection` };
    }

    try {
      const apiKey = this.tokenEncryption.decrypt(row.encryptedApiKey);
      return this.validateKey(provider, apiKey);
    } catch (error) {
      const message = error instanceof Error ? error.message : `Failed to decrypt ${provider} key`;
      this.logger.warn({ code: 'CODING_AGENT_STORED_KEY_INVALID', provider, message });
      // Undecryptable ciphertext only goes away when the key is replaced.
      return { valid: false, displayName: null, error: message, rejected: true };
    }
  }

  private async validateKey(
    provider: CodingAgentProviderId,
    apiKey: string,
  ): Promise<CodingAgentValidateResult> {
    try {
      switch (provider) {
        case 'cursor':
          return await this.validateCursor(apiKey);
        case 'tembo':
          return await this.validateTembo(apiKey);
        case 'devin':
          return await this.validateDevin(apiKey);
        default:
          return assertNever(provider);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : `Failed to validate ${provider} key`;
      this.logger.warn({ code: 'CODING_AGENT_VALIDATE_FAILED', provider, message });
      return { valid: false, displayName: null, error: message };
    }
  }

  private async validateCursor(apiKey: string): Promise<CodingAgentValidateResult> {
    const response = await fetch(CURSOR_ME_URL, {
      headers: {
        Authorization: `Bearer ${apiKey}`,
        Accept: 'application/json',
      },
    });
    const payload = (await response.json().catch(() => ({}))) as Record<string, unknown>;
    if (!response.ok) {
      return keyRejection('Cursor', response.status);
    }

    // /v1/me returns the key owner's email, or only the key name for team keys.
    const owner = this.readString(payload, ['userEmail', 'apiKeyName']);
    return { valid: true, displayName: owner ? `Cursor (${owner})` : 'Cursor', error: null };
  }

  private async validateTembo(apiKey: string): Promise<CodingAgentValidateResult> {
    const response = await fetch(TEMBO_SESSION_LIST_URL, {
      headers: {
        Authorization: `Bearer ${apiKey}`,
        Accept: 'application/json',
      },
    });
    if (!response.ok) {
      return keyRejection('Tembo', response.status);
    }
    return { valid: true, displayName: 'Tembo', error: null };
  }

  private async validateDevin(apiKey: string): Promise<CodingAgentValidateResult> {
    const response = await fetch(DEVIN_SELF_URL, {
      headers: {
        Authorization: `Bearer ${apiKey}`,
        Accept: 'application/json',
      },
    });
    const payload = (await response.json().catch(() => ({}))) as DevinSelf;
    if (!response.ok) {
      return keyRejection('Devin', response.status);
    }
    // Sessions are org-scoped; an enterprise-level key can't create them.
    if (!devinOrgId(payload)) {
      return { valid: false, displayName: null, error: DEVIN_NO_ORG_MESSAGE, rejected: true };
    }

    const owner = devinPrincipalName(payload);
    return { valid: true, displayName: owner ? `Devin (${owner})` : 'Devin', error: null };
  }

  private async findConnection(organizationId: string, provider: CodingAgentProviderId) {
    const [row] = await this.drizzle.db
      .select()
      .from(codingAgentConnections)
      .where(
        and(
          eq(codingAgentConnections.organizationId, organizationId),
          eq(codingAgentConnections.provider, provider),
        ),
      )
      .limit(1);
    return row ?? null;
  }

  private async clearDefault(organizationId: string): Promise<void> {
    await this.drizzle.db
      .update(codingAgentConnections)
      .set({ isDefault: false, updatedAt: new Date() })
      .where(
        and(
          eq(codingAgentConnections.organizationId, organizationId),
          eq(codingAgentConnections.isDefault, true),
        ),
      );
  }

  private defaultDisplayName(provider: CodingAgentProviderId): string {
    return CODING_AGENT_LABELS[provider];
  }

  private readString(record: Record<string, unknown>, keys: string[]): string | null {
    for (const key of keys) {
      const value = record[key];
      if (typeof value === 'string' && value.trim()) return value.trim();
    }
    return null;
  }
}

function assertNever(provider: never): never {
  throw new Error(`Unsupported coding agent provider: ${String(provider)}`);
}

function keyRejection(vendor: string, status: number): CodingAgentValidateResult {
  return {
    valid: false,
    displayName: null,
    error: rejectionMessage(vendor, status),
    rejected: status === 401 || status === 403,
  };
}

function rejectionMessage(vendor: string, status: number): string {
  if (status === 401 || status === 403) {
    return `${vendor} rejected this API key (${status})`;
  }
  return `Could not verify the ${vendor} API key: ${vendor} returned ${status}. Try again shortly.`;
}
