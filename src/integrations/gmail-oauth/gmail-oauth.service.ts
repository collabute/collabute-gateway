import { Injectable, Logger } from '@nestjs/common';
import { createHmac, randomBytes, timingSafeEqual } from 'crypto';
import { eq } from 'drizzle-orm';
import { TokenEncryptionService } from '@/core/common/services/token-encryption.service';
import { ConfigService } from '@/core/config/config.service';
import { DrizzleService } from '@/database/drizzle.service';
import { gmailOAuthTokens } from '@/database/schema';
import { IntegrationNotificationService } from '@/integrations/shared/integration-notification.service';

const GMAIL_READONLY_SCOPE = 'https://www.googleapis.com/auth/gmail.readonly';
const STATE_TTL_MS = 10 * 60 * 1000;
const MAX_DEMO_MESSAGES = 8;

interface GoogleTokenResponse {
  access_token: string;
  refresh_token?: string;
  expires_in: number;
  scope: string;
}

interface GmailProfileResponse {
  emailAddress?: string;
}

interface GmailMessageHeader {
  name?: string;
  value?: string;
}

interface GmailMessageResponse {
  id?: string;
  threadId?: string;
  snippet?: string;
  internalDate?: string;
  payload?: { headers?: GmailMessageHeader[] };
}

interface GmailMessageListResponse {
  messages?: Array<{ id?: string }>;
}

export interface GmailDemoMessage {
  id: string;
  threadId: string | null;
  subject: string;
  from: string | null;
  receivedAt: string | null;
  snippet: string | null;
}

interface GmailOAuthState {
  provider: 'gmail';
  userId: string;
  expiresAt: number;
  nonce: string;
  signature: string;
}

@Injectable()
export class GmailOAuthService {
  private readonly logger = new Logger(GmailOAuthService.name);
  private readonly clientId: string;
  private readonly clientSecret: string;
  private readonly appUrl: string;
  private readonly frontendUrl: string;
  private readonly hmacSecret: string;
  private readonly allowedWorkosEmails: ReadonlySet<string>;

  constructor(
    private readonly drizzle: DrizzleService,
    private readonly config: ConfigService,
    private readonly tokenEncryption: TokenEncryptionService,
    private readonly integrationNotifications: IntegrationNotificationService,
  ) {
    this.clientId = this.config.get('GOOGLE_GMAIL_WEB_CLIENT_ID') ?? '';
    this.clientSecret = this.config.get('GOOGLE_GMAIL_WEB_CLIENT_SECRET') ?? '';
    this.appUrl = this.config.get('APP_URL') ?? 'http://localhost:8080';
    this.frontendUrl = this.config.get('FRONTEND_URL') ?? 'http://localhost:3000';
    this.hmacSecret = this.config.get('INTERNAL_SERVICE_KEY') ?? '';
    this.allowedWorkosEmails = new Set(
      (this.config.get('GMAIL_DEMO_ALLOWED_WORKOS_EMAILS') ?? '')
        .split(',')
        .map((email) => email.trim().toLowerCase())
        .filter(Boolean),
    );
  }

  isAvailableForWorkosEmail(email: string): boolean {
    return this.allowedWorkosEmails.has(email.trim().toLowerCase());
  }

  getConfigurationError(): string | null {
    const missing: string[] = [];
    if (!this.clientId) missing.push('GOOGLE_GMAIL_WEB_CLIENT_ID');
    if (!this.clientSecret) missing.push('GOOGLE_GMAIL_WEB_CLIENT_SECRET');
    if (!this.hmacSecret) missing.push('INTERNAL_SERVICE_KEY');
    return missing.length ? `Gmail OAuth is not configured. Missing ${missing.join(', ')}.` : null;
  }

  getAuthUrl(userId: string, workosEmail: string): { url: string; state: string } {
    this.assertAvailableForWorkosEmail(workosEmail);
    const configurationError = this.getConfigurationError();
    if (configurationError) throw new Error(configurationError);

    const state = this.createState(userId);
    const params = new URLSearchParams({
      client_id: this.clientId,
      redirect_uri: this.callbackUrl,
      response_type: 'code',
      scope: GMAIL_READONLY_SCOPE,
      access_type: 'offline',
      prompt: 'consent',
      state,
    });
    return { url: `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`, state };
  }

  async handleCallback(input: { code?: string; state?: string; error?: string }): Promise<string> {
    if (!input.state) return this.completeRedirect('error', 'missing_params');

    let state: GmailOAuthState;
    try {
      state = this.parseState(input.state);
    } catch {
      return this.completeRedirect('error', 'expired_or_invalid_state');
    }

    if (input.error) return this.completeRedirect('error', input.error);
    if (!input.code) return this.completeRedirect('error', 'missing_params');

    try {
      const tokens = await this.exchangeCode(input.code);
      const email = await this.getGmailEmail(tokens.access_token);
      await this.saveTokens(state.userId, tokens, email);
      return this.completeRedirect('success');
    } catch (error) {
      this.logger.error(
        `Gmail OAuth callback failed for WorkOS user ${state.userId}: ${error instanceof Error ? error.message : String(error)}`,
      );
      return this.completeRedirect('error', 'oauth_exchange_failed');
    }
  }

  async getStatus(
    userId: string,
    workosEmail: string,
  ): Promise<{
    available: boolean;
    connected: boolean;
    email?: string;
    needsReauth?: boolean;
  }> {
    if (!this.isAvailableForWorkosEmail(workosEmail)) {
      return { available: false, connected: false };
    }

    const [record] = await this.drizzle.db
      .select({ email: gmailOAuthTokens.email, scopes: gmailOAuthTokens.scopes })
      .from(gmailOAuthTokens)
      .where(eq(gmailOAuthTokens.userId, userId))
      .limit(1);

    if (!record) return { available: true, connected: false };
    const granted = new Set(record.scopes.split(/\s+/).filter(Boolean));
    return {
      available: true,
      connected: true,
      email: record.email ?? undefined,
      needsReauth: !granted.has(GMAIL_READONLY_SCOPE),
    };
  }

  async listDemoMessages(userId: string, workosEmail: string): Promise<GmailDemoMessage[]> {
    this.assertAvailableForWorkosEmail(workosEmail);
    const accessToken = await this.getAccessToken(userId);
    if (!accessToken) return [];

    const listResponse = await fetch(
      `https://gmail.googleapis.com/gmail/v1/users/me/messages?${new URLSearchParams({
        maxResults: String(MAX_DEMO_MESSAGES),
        q: 'newer_than:90d {meeting invite calendar}',
      })}`,
      { headers: { Authorization: `Bearer ${accessToken}` } },
    );
    if (!listResponse.ok) {
      throw new Error(`Gmail message listing failed: ${listResponse.status}`);
    }

    const listed = (await listResponse.json()) as GmailMessageListResponse;
    const messageIds = (listed.messages ?? [])
      .map((message) => message.id)
      .filter((id): id is string => Boolean(id));

    const messages = await Promise.all(
      messageIds.map((id) => this.getMessage(accessToken, id).catch(() => null)),
    );
    return messages.filter((message): message is GmailDemoMessage => message !== null);
  }

  async disconnect(userId: string, workosEmail: string): Promise<void> {
    this.assertAvailableForWorkosEmail(workosEmail);
    await this.drizzle.db.delete(gmailOAuthTokens).where(eq(gmailOAuthTokens.userId, userId));
    this.integrationNotifications.notifyDisconnected(userId, 'gmail');
  }

  private get callbackUrl(): string {
    return `${this.appUrl.replace(/\/$/, '')}/api/gmail-oauth/oauth/callback`;
  }

  private completeRedirect(status: 'success' | 'error', error?: string): string {
    const params = new URLSearchParams({ provider: 'gmail', status });
    if (error) params.set('error', error);
    return `${this.frontendUrl.replace(/\/$/, '')}/app/integrations?${params.toString()}`;
  }

  private assertAvailableForWorkosEmail(email: string): void {
    if (!this.isAvailableForWorkosEmail(email)) {
      throw new Error('Gmail verification demo is not enabled for this WorkOS account');
    }
  }

  private createState(userId: string): string {
    const nonce = randomBytes(16).toString('hex');
    const expiresAt = Date.now() + STATE_TTL_MS;
    const payload = this.statePayload(userId, expiresAt, nonce);
    const signature = createHmac('sha256', this.hmacSecret).update(payload).digest('hex');
    return Buffer.from(
      JSON.stringify({
        provider: 'gmail',
        userId,
        expiresAt,
        nonce,
        signature,
      } satisfies GmailOAuthState),
    ).toString('base64url');
  }

  private parseState(stateParam: string): GmailOAuthState {
    const state = JSON.parse(
      Buffer.from(stateParam, 'base64url').toString('utf8'),
    ) as Partial<GmailOAuthState>;
    if (
      state.provider !== 'gmail' ||
      !state.userId ||
      !state.nonce ||
      !state.signature ||
      typeof state.expiresAt !== 'number' ||
      state.expiresAt < Date.now()
    ) {
      throw new Error('Invalid Gmail OAuth state');
    }

    const expected = createHmac('sha256', this.hmacSecret)
      .update(this.statePayload(state.userId, state.expiresAt, state.nonce))
      .digest('hex');
    const actualBuffer = Buffer.from(state.signature, 'hex');
    const expectedBuffer = Buffer.from(expected, 'hex');
    if (
      actualBuffer.length !== expectedBuffer.length ||
      !timingSafeEqual(actualBuffer, expectedBuffer)
    ) {
      throw new Error('Invalid Gmail OAuth state signature');
    }
    return state as GmailOAuthState;
  }

  private statePayload(userId: string, expiresAt: number, nonce: string): string {
    return `gmail:${userId}:${expiresAt}:${nonce}`;
  }

  private async exchangeCode(code: string): Promise<GoogleTokenResponse> {
    const response = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: this.clientId,
        client_secret: this.clientSecret,
        code,
        grant_type: 'authorization_code',
        redirect_uri: this.callbackUrl,
      }),
    });
    if (!response.ok) throw new Error(`Gmail token exchange failed: ${response.status}`);
    return response.json() as Promise<GoogleTokenResponse>;
  }

  private async getGmailEmail(accessToken: string): Promise<string | undefined> {
    const response = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/profile', {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (!response.ok) return undefined;
    const profile = (await response.json()) as GmailProfileResponse;
    return profile.emailAddress;
  }

  private async saveTokens(
    userId: string,
    tokens: GoogleTokenResponse,
    email?: string,
  ): Promise<void> {
    const expiresAt = new Date(Date.now() + tokens.expires_in * 1000);
    const [existing] = await this.drizzle.db
      .select({ id: gmailOAuthTokens.id })
      .from(gmailOAuthTokens)
      .where(eq(gmailOAuthTokens.userId, userId))
      .limit(1);

    if (existing) {
      await this.drizzle.db
        .update(gmailOAuthTokens)
        .set({
          accessTokenEncrypted: this.tokenEncryption.encrypt(tokens.access_token),
          ...(tokens.refresh_token
            ? { refreshTokenEncrypted: this.tokenEncryption.encrypt(tokens.refresh_token) }
            : {}),
          expiresAt,
          scopes: tokens.scope,
          ...(email ? { email } : {}),
        })
        .where(eq(gmailOAuthTokens.userId, userId));
      return;
    }

    if (!tokens.refresh_token)
      throw new Error('Refresh token is required for a new Gmail connection');
    await this.drizzle.db.insert(gmailOAuthTokens).values({
      userId,
      accessTokenEncrypted: this.tokenEncryption.encrypt(tokens.access_token),
      refreshTokenEncrypted: this.tokenEncryption.encrypt(tokens.refresh_token),
      expiresAt,
      scopes: tokens.scope,
      email,
    });
    this.integrationNotifications.notifyConnected(userId, 'gmail');
  }

  private async getAccessToken(userId: string): Promise<string | null> {
    const [record] = await this.drizzle.db
      .select()
      .from(gmailOAuthTokens)
      .where(eq(gmailOAuthTokens.userId, userId))
      .limit(1);
    if (!record) return null;

    if (record.expiresAt.getTime() >= Date.now() + 5 * 60 * 1000) {
      return this.tokenEncryption.decrypt(record.accessTokenEncrypted);
    }

    const response = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: this.clientId,
        client_secret: this.clientSecret,
        refresh_token: this.tokenEncryption.decrypt(record.refreshTokenEncrypted),
        grant_type: 'refresh_token',
      }),
    });
    if (!response.ok) {
      this.logger.warn(`Gmail token refresh failed for user ${userId}: ${response.status}`);
      return null;
    }

    const tokens = (await response.json()) as GoogleTokenResponse;
    await this.drizzle.db
      .update(gmailOAuthTokens)
      .set({
        accessTokenEncrypted: this.tokenEncryption.encrypt(tokens.access_token),
        ...(tokens.refresh_token
          ? { refreshTokenEncrypted: this.tokenEncryption.encrypt(tokens.refresh_token) }
          : {}),
        expiresAt: new Date(Date.now() + tokens.expires_in * 1000),
        ...(tokens.scope ? { scopes: tokens.scope } : {}),
      })
      .where(eq(gmailOAuthTokens.userId, userId));
    return tokens.access_token;
  }

  private async getMessage(accessToken: string, id: string): Promise<GmailDemoMessage> {
    const params = new URLSearchParams({ format: 'metadata', metadataHeaders: 'From' });
    params.append('metadataHeaders', 'Subject');
    const response = await fetch(
      `https://gmail.googleapis.com/gmail/v1/users/me/messages/${encodeURIComponent(id)}?${params}`,
      { headers: { Authorization: `Bearer ${accessToken}` } },
    );
    if (!response.ok) throw new Error(`Gmail message retrieval failed: ${response.status}`);
    const message = (await response.json()) as GmailMessageResponse;
    const headers = new Map(
      (message.payload?.headers ?? [])
        .filter((header) => header.name && header.value)
        .map((header) => [header.name!.toLowerCase(), header.value!] as const),
    );
    return {
      id: message.id ?? id,
      threadId: message.threadId ?? null,
      subject: headers.get('subject') ?? 'Untitled email',
      from: headers.get('from') ?? null,
      receivedAt: message.internalDate
        ? new Date(Number(message.internalDate)).toISOString()
        : null,
      snippet: message.snippet?.slice(0, 280) ?? null,
    };
  }
}
