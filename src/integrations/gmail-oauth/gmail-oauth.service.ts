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
const MAX_AGENT_MESSAGES = 25;
const MAX_AGENT_THREAD_MESSAGES = 20;
const MAX_AGENT_BODY_CHARS = 24_000;
const MAX_AGENT_ATTACHMENT_BYTES = 1_000_000;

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
  historyId?: string;
  labelIds?: string[];
  payload?: GmailMessagePart;
}

interface GmailMessageListResponse {
  messages?: Array<{ id?: string }>;
  nextPageToken?: string;
  resultSizeEstimate?: number;
}

interface GmailMessagePart {
  partId?: string;
  mimeType?: string;
  filename?: string;
  headers?: GmailMessageHeader[];
  body?: { attachmentId?: string; size?: number; data?: string };
  parts?: GmailMessagePart[];
}

interface GmailThreadResponse {
  id?: string;
  historyId?: string;
  messages?: GmailMessageResponse[];
}

interface GmailLabelsResponse {
  labels?: Array<{
    id?: string;
    name?: string;
    type?: string;
    messageListVisibility?: string;
    labelListVisibility?: string;
    messagesTotal?: number;
    messagesUnread?: number;
    threadsTotal?: number;
    threadsUnread?: number;
  }>;
}

interface GmailAttachmentResponse {
  size?: number;
  data?: string;
}

export interface GmailDemoMessage {
  id: string;
  threadId: string | null;
  subject: string;
  from: string | null;
  receivedAt: string | null;
  snippet: string | null;
}

export class GmailNotConnectedError extends Error {
  constructor(message = 'Gmail is not connected or requires reauthorization') {
    super(message);
    this.name = 'GmailNotConnectedError';
  }
}

export interface GmailAgentStatus {
  connected: boolean;
  email?: string;
  needsReauth?: boolean;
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

    const status = await this.getAgentStatus(userId);
    return {
      available: true,
      ...status,
    };
  }

  /**
   * Internal status for agent tool discovery. This is deliberately separate
   * from the WorkOS demo gate: the gateway still owns the token, and MCP
   * authentication additionally binds every request to this exact user.
   */
  async getAgentStatus(userId: string): Promise<GmailAgentStatus> {
    const [record] = await this.drizzle.db
      .select({ email: gmailOAuthTokens.email, scopes: gmailOAuthTokens.scopes })
      .from(gmailOAuthTokens)
      .where(eq(gmailOAuthTokens.userId, userId))
      .limit(1);

    if (!record) return { connected: false };
    const granted = new Set(record.scopes.split(/\s+/).filter(Boolean));
    return {
      connected: true,
      email: record.email ?? undefined,
      needsReauth: !granted.has(GMAIL_READONLY_SCOPE),
    };
  }

  async getProfileForAgent(userId: string): Promise<Record<string, unknown>> {
    const accessToken = await this.requireAccessToken(userId);
    const profile = await this.gmailGet<
      GmailProfileResponse & { messagesTotal?: number; threadsTotal?: number; historyId?: string }
    >(accessToken, '/profile');
    return {
      emailAddress: profile.emailAddress ?? null,
      messagesTotal: profile.messagesTotal ?? null,
      threadsTotal: profile.threadsTotal ?? null,
      historyId: profile.historyId ?? null,
    };
  }

  async listLabelsForAgent(userId: string): Promise<Record<string, unknown>> {
    const accessToken = await this.requireAccessToken(userId);
    const response = await this.gmailGet<GmailLabelsResponse>(accessToken, '/labels');
    return {
      labels: (response.labels ?? []).map((label) => ({
        id: label.id ?? null,
        name: label.name ?? null,
        type: label.type ?? null,
        messageListVisibility: label.messageListVisibility ?? null,
        labelListVisibility: label.labelListVisibility ?? null,
        messagesTotal: label.messagesTotal ?? null,
        messagesUnread: label.messagesUnread ?? null,
        threadsTotal: label.threadsTotal ?? null,
        threadsUnread: label.threadsUnread ?? null,
      })),
    };
  }

  async searchMessagesForAgent(
    userId: string,
    input: { query?: string; labelIds?: string[]; maxResults?: number; pageToken?: string },
  ): Promise<Record<string, unknown>> {
    const accessToken = await this.requireAccessToken(userId);
    const params = new URLSearchParams({
      maxResults: String(Math.min(input.maxResults ?? 10, MAX_AGENT_MESSAGES)),
    });
    if (input.query?.trim()) params.set('q', input.query.trim());
    if (input.pageToken?.trim()) params.set('pageToken', input.pageToken.trim());
    for (const labelId of input.labelIds ?? []) params.append('labelIds', labelId);

    const listed = await this.gmailGet<GmailMessageListResponse>(
      accessToken,
      `/messages?${params.toString()}`,
    );
    const ids = (listed.messages ?? [])
      .map((message) => message.id)
      .filter((id): id is string => Boolean(id));
    const messages = await Promise.all(
      ids.map((id) => this.getMessageForAgentWithToken(accessToken, id)),
    );
    return {
      messages,
      nextPageToken: listed.nextPageToken ?? null,
      resultSizeEstimate: listed.resultSizeEstimate ?? null,
    };
  }

  async getMessageForAgent(userId: string, messageId: string): Promise<Record<string, unknown>> {
    return this.getMessageForAgentWithToken(await this.requireAccessToken(userId), messageId);
  }

  async getThreadForAgent(userId: string, threadId: string): Promise<Record<string, unknown>> {
    const accessToken = await this.requireAccessToken(userId);
    const response = await this.gmailGet<GmailThreadResponse>(
      accessToken,
      `/threads/${encodeURIComponent(threadId)}?format=full`,
    );
    const messages = (response.messages ?? []).slice(-MAX_AGENT_THREAD_MESSAGES);
    return {
      id: response.id ?? threadId,
      historyId: response.historyId ?? null,
      messages: messages.map((message) => this.toAgentMessage(message)),
      truncated: (response.messages?.length ?? 0) > messages.length,
    };
  }

  async getAttachmentForAgent(
    userId: string,
    messageId: string,
    attachmentId: string,
    maxBytes?: number,
  ): Promise<Record<string, unknown>> {
    const accessToken = await this.requireAccessToken(userId);
    const attachment = await this.gmailGet<GmailAttachmentResponse>(
      accessToken,
      `/messages/${encodeURIComponent(messageId)}/attachments/${encodeURIComponent(attachmentId)}`,
    );
    const encoded = attachment.data ?? '';
    const decoded = Buffer.from(encoded, 'base64url');
    const limit = Math.min(maxBytes ?? MAX_AGENT_ATTACHMENT_BYTES, MAX_AGENT_ATTACHMENT_BYTES);
    const bytes = decoded.subarray(0, limit);
    return {
      messageId,
      attachmentId,
      size: attachment.size ?? decoded.length,
      returnedBytes: bytes.length,
      truncated: decoded.length > bytes.length,
      dataBase64Url: bytes.toString('base64url'),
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

  private async requireAccessToken(userId: string): Promise<string> {
    const status = await this.getAgentStatus(userId);
    if (!status.connected || status.needsReauth) throw new GmailNotConnectedError();
    const accessToken = await this.getAccessToken(userId);
    if (!accessToken) throw new GmailNotConnectedError();
    return accessToken;
  }

  private async gmailGet<T>(accessToken: string, path: string): Promise<T> {
    const response = await fetch(`https://gmail.googleapis.com/gmail/v1/users/me${path}`, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (response.status === 401 || response.status === 403) {
      throw new GmailNotConnectedError(
        'Gmail rejected the stored connection; reconnect Gmail to continue',
      );
    }
    if (!response.ok) throw new Error(`Gmail read request failed: ${response.status}`);
    return response.json() as Promise<T>;
  }

  private async getMessageForAgentWithToken(
    accessToken: string,
    messageId: string,
  ): Promise<Record<string, unknown>> {
    const message = await this.gmailGet<GmailMessageResponse>(
      accessToken,
      `/messages/${encodeURIComponent(messageId)}?format=full`,
    );
    return this.toAgentMessage(message);
  }

  private toAgentMessage(message: GmailMessageResponse): Record<string, unknown> {
    const headers = Object.fromEntries(
      (message.payload?.headers ?? [])
        .filter((header) => header.name && header.value)
        .map((header) => [header.name!.toLowerCase(), header.value!] as const),
    );
    const content = this.extractMessageContent(message.payload);
    return {
      id: message.id ?? null,
      threadId: message.threadId ?? null,
      historyId: message.historyId ?? null,
      internalDate: message.internalDate
        ? new Date(Number(message.internalDate)).toISOString()
        : null,
      labelIds: message.labelIds ?? [],
      headers,
      snippet: message.snippet ?? null,
      textBody: content.text || null,
      htmlBody: content.html || null,
      bodyTruncated: content.truncated,
      attachments: content.attachments,
    };
  }

  private extractMessageContent(payload?: GmailMessagePart): {
    text: string;
    html: string;
    truncated: boolean;
    attachments: Array<Record<string, unknown>>;
  } {
    const textParts: string[] = [];
    const htmlParts: string[] = [];
    const attachments: Array<Record<string, unknown>> = [];
    let truncated = false;

    const append = (target: string[], value: string) => {
      const remaining = MAX_AGENT_BODY_CHARS - target.join('').length;
      if (remaining <= 0) {
        truncated = true;
        return;
      }
      if (value.length > remaining) truncated = true;
      target.push(value.slice(0, remaining));
    };
    const visit = (part: GmailMessagePart | undefined): void => {
      if (!part) return;
      const body = part.body;
      const mimeType = part.mimeType?.toLowerCase() ?? '';
      if (part.filename || body?.attachmentId) {
        attachments.push({
          partId: part.partId ?? null,
          attachmentId: body?.attachmentId ?? null,
          filename: part.filename ?? null,
          mimeType: part.mimeType ?? null,
          size: body?.size ?? null,
        });
      }
      if (body?.data) {
        const value = Buffer.from(body.data, 'base64url').toString('utf8');
        if (mimeType === 'text/plain') append(textParts, value);
        if (mimeType === 'text/html') append(htmlParts, value);
      }
      for (const child of part.parts ?? []) visit(child);
    };
    visit(payload);
    return { text: textParts.join('\n'), html: htmlParts.join('\n'), truncated, attachments };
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
