import {
  BadRequestException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  UnauthorizedException,
  forwardRef,
} from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { createHmac, createPrivateKey, randomBytes, timingSafeEqual } from 'crypto';
import { importPKCS8, SignJWT } from 'jose';
import { ConfigService } from '@/core/config/config.service';
import { TokenEncryptionService } from '@/core/common/services/token-encryption.service';
import { DrizzleService } from '@/database/drizzle.service';
import { githubInstallations, organization } from '@/database/schema';
import { safeOAuthErrorCode } from '@/integrations/shared/mobile-oauth-return.util';
import { ImplementationReviewService } from '@/implementation/implementation-review.service';
import { PullRequestTrackerService } from '@/implementation/pull-request-tracker.service';
import { ImplementationStatusService } from '@/implementation/implementation-status.service';
import {
  githubFullNamesFromAllowed,
  isGithubRepoFullName,
  matchesAllowedGithubRepo,
  parseGithubReturnTarget,
  type GithubAppInfo,
  type GithubBranchSummary,
  type GithubCallbackResult,
  type GithubConnectionStatus,
  type GithubEncryptedTokenPayload,
  type GithubInstallationAccess,
  type GithubInstallationApi,
  type GithubInstallationRepositoriesApi,
  type GithubOAuthState,
  type GithubRepoSummary,
  type GithubReturnTarget,
} from './github.types';

const GITHUB_API = 'https://api.github.com';
const GITHUB_ACCEPT = 'application/vnd.github+json';
const GITHUB_API_VERSION = '2022-11-28';
const INSTALLATION_TOKEN_REFRESH_SKEW_MS = 2 * 60 * 1000;
const STATE_TTL_MS = 10 * 60 * 1000;
const DISCONNECTED_STATUS: GithubConnectionStatus = {
  isConnected: false,
  connected: false,
  provider: 'github',
  displayName: null,
  accountLogin: null,
  installationId: null,
  host: GITHUB_API,
  organizationId: null,
  projectId: null,
  scopes: [],
  status: 'disconnected',
  lastValidatedAt: null,
  lastValidationError: null,
  connectedBy: null,
  expiresAt: null,
  allowedResources: {},
};

@Injectable()
export class GithubAppService {
  private readonly logger = new Logger(GithubAppService.name);
  private readonly appId: string;
  private readonly clientId: string;
  private readonly clientSecret: string;
  private readonly privateKeyPem: string;
  private readonly webhookSecret: string;
  private readonly hmacSecret: string;
  private readonly appUrl: string;
  private readonly redirectUri: string;
  private cachedAppSlug: string | null = null;

  constructor(
    private readonly configService: ConfigService,
    private readonly drizzle: DrizzleService,
    private readonly tokenEncryption: TokenEncryptionService,
    @Inject(forwardRef(() => ImplementationStatusService))
    private readonly implementationStatus: ImplementationStatusService,
    @Inject(forwardRef(() => ImplementationReviewService))
    private readonly implementationReview: ImplementationReviewService,
    @Inject(forwardRef(() => PullRequestTrackerService))
    private readonly pullRequestTracker: PullRequestTrackerService,
  ) {
    this.appId = (this.configService.get('GITHUB_APP_ID') ?? '').trim();
    this.clientId = (this.configService.get('GITHUB_APP_CLIENT_ID') ?? '').trim();
    this.clientSecret = (this.configService.get('GITHUB_APP_CLIENT_SECRET') ?? '').trim();
    this.privateKeyPem = this.normalizePem(
      this.configService.get('GITHUB_APP_PRIVATE_KEY') ?? '',
    );
    this.webhookSecret = (this.configService.get('GITHUB_APP_WEBHOOK_SECRET') ?? '').trim();
    const internalServiceKey = this.configService.get('INTERNAL_SERVICE_KEY');
    if (this.isConfigured() && !internalServiceKey) {
      throw new Error('INTERNAL_SERVICE_KEY is required when GitHub App is enabled');
    }
    this.hmacSecret = internalServiceKey ?? '';
    this.appUrl = this.configService.get('APP_URL') ?? 'http://localhost:8080';
    this.redirectUri = `${this.appUrl.replace(/\/+$/, '')}/api/github/oauth/callback`;
  }

  isConfigured(): boolean {
    return Boolean(this.appId && this.clientId && this.clientSecret && this.privateKeyPem);
  }

  getMissingConfiguration(): string[] {
    const missing: string[] = [];
    if (!this.appId) missing.push('GITHUB_APP_ID');
    if (!this.clientId) missing.push('GITHUB_APP_CLIENT_ID');
    if (!this.clientSecret) missing.push('GITHUB_APP_CLIENT_SECRET');
    if (!this.privateKeyPem) missing.push('GITHUB_APP_PRIVATE_KEY');
    return missing;
  }

  async getInstallUrl(
    organizationId: string,
    userId: string,
    options: { returnTo?: GithubReturnTarget } = {},
  ): Promise<string> {
    if (!this.isConfigured()) {
      throw new BadRequestException('GitHub App is not configured');
    }

    const slug = await this.getAppSlug();
    const state = this.createState(organizationId, userId, options.returnTo);
    return `https://github.com/apps/${encodeURIComponent(slug)}/installations/new?state=${encodeURIComponent(state)}`;
  }

  async handleCallback(input: {
    installationId?: string;
    code?: string;
    state?: string;
  }): Promise<GithubCallbackResult> {
    if (!input.state) {
      throw new BadRequestException('Missing required OAuth state');
    }
    if (!input.installationId) {
      throw new BadRequestException('Missing GitHub installation id');
    }

    const parsedState = this.parseState(input.state);
    await this.assertOrganizationExists(parsedState.organizationId);
    const installerUserId = await this.resolveInstallerUserId(parsedState.userId);
    await this.persistInstallation({
      organizationId: parsedState.organizationId,
      installationId: input.installationId,
      installerUserId,
    });

    return {
      organizationId: parsedState.organizationId,
      installedBy: installerUserId,
      redirectUrl: this.resolveSuccessRedirect(parsedState.returnTo),
    };
  }

  resolveErrorRedirect(error: string, state?: string): string {
    const code = safeOAuthErrorCode(error);
    const returnTo = state ? this.tryParseReturnTo(state) : undefined;
    if (returnTo === 'mobile') {
      return `collabute-mobile://integrations/oauth-complete?provider=github&status=error&error=${encodeURIComponent(code)}`;
    }
    if (returnTo === 'web') {
      return `${this.frontendUrl}/app/integrations?provider=github&status=error&error=${encodeURIComponent(code)}`;
    }
    if (returnTo === 'desktop') {
      return `collabute://open?integration=github&status=error&error=${encodeURIComponent(code)}`;
    }
    return `${this.appUrl}/auth/oauth/complete?provider=github&status=error&error=${encodeURIComponent(code)}`;
  }

  async getStatus(organizationId: string): Promise<GithubConnectionStatus> {
    const row = await this.findInstallation(organizationId);
    if (!row) return { ...DISCONNECTED_STATUS, organizationId };

    return {
      isConnected: true,
      connected: true,
      provider: 'github',
      displayName: row.accountLogin,
      accountLogin: row.accountLogin,
      installationId: row.installationId,
      host: GITHUB_API,
      organizationId,
      projectId: null,
      scopes: ['repo'],
      status: 'active',
      lastValidatedAt: row.updatedAt?.toISOString() ?? null,
      lastValidationError: null,
      connectedBy: row.installerUserId,
      expiresAt: null,
      allowedResources: {
        owners: [row.accountLogin],
        repositories: githubFullNamesFromAllowed(row.allowedRepoIds),
      },
    };
  }

  async listRepos(organizationId: string): Promise<GithubRepoSummary[]> {
    const access = await this.getInstallationAccess(organizationId);
    if (!access) return [];
    return this.fetchInstallationRepos(access.token, access.allowedRepoIds);
  }

  async listBranches(
    organizationId: string,
    repoFullName: string,
  ): Promise<GithubBranchSummary[]> {
    const access = await this.getInstallationAccess(organizationId);
    if (!access) {
      throw new BadRequestException('GitHub App is not connected');
    }

    const fullName = repoFullName.trim();
    if (!isGithubRepoFullName(fullName)) {
      throw new BadRequestException('Use owner/name.');
    }

    if (
      access.allowedRepoIds.length > 0 &&
      !matchesAllowedGithubRepo({ fullName }, access.allowedRepoIds)
    ) {
      throw new ForbiddenException('This repository is not available to the GitHub App');
    }

    const [owner, repo] = fullName.split('/');
    const items: GithubBranchSummary[] = [];
    const seen = new Set<string>();
    let page = 1;

    while (page <= 20) {
      const data = await this.githubFetch<Array<{ name?: string; protected?: boolean }>>(
        `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/branches?per_page=100&page=${page}`,
        access.token,
      );
      const rows = Array.isArray(data) ? data : [];
      for (const row of rows) {
        const name = typeof row.name === 'string' ? row.name.trim() : '';
        if (!name || seen.has(name)) continue;
        seen.add(name);
        items.push({ name, protected: row.protected === true });
      }
      if (rows.length < 100) break;
      page += 1;
    }

    return items;
  }

  async disconnect(organizationId: string): Promise<void> {
    await this.drizzle.db
      .delete(githubInstallations)
      .where(eq(githubInstallations.organizationId, organizationId));
  }

  async getInstallationAccess(organizationId: string): Promise<GithubInstallationAccess | null> {
    const row = await this.findInstallation(organizationId);
    if (!row) return null;

    const token = await this.getInstallationToken(row.installationId, row.encryptedToken, row.id);
    return {
      installationId: row.installationId,
      accountLogin: row.accountLogin,
      token,
      allowedRepoIds: row.allowedRepoIds,
      allowedRepositories: githubFullNamesFromAllowed(row.allowedRepoIds),
    };
  }

  async handleWebhook(rawBody: Buffer, signature: string | undefined, event: string): Promise<void> {
    this.verifyWebhookSignature(rawBody, signature);
    const payload = this.parseWebhookPayload(rawBody);

    if (event === 'installation') {
      await this.handleInstallationEvent(payload);
      return;
    }

    if (event === 'installation_repositories') {
      await this.handleInstallationRepositoriesEvent(payload);
      return;
    }

    if (event === 'pull_request') {
      // The review flow and the PR snapshot (merge state for the meeting trail)
      // are independent; one failing must not skip the other. Rethrow so
      // GitHub redelivers.
      const results = await Promise.allSettled([
        this.implementationStatus.handleGithubPullRequest(payload),
        this.pullRequestTracker.recordWebhook(payload),
      ]);
      const failed = results.find(
        (result): result is PromiseRejectedResult => result.status === 'rejected',
      );
      if (failed) throw failed.reason;
      return;
    }

    if (event === 'issue_comment') {
      await this.implementationReview.handleGithubIssueComment(payload);
      return;
    }

    if (event === 'pull_request_review') {
      await this.implementationReview.handleGithubPullRequestReview(payload);
    }
  }

  async getPullRequest(
    organizationId: string,
    repoFullName: string,
    prNumber: number,
  ): Promise<{
    number: number | null;
    state: string | null;
    merged: boolean | null;
    mergedAt: string | null;
    title: string | null;
    body: string | null;
    changedFiles: number | null;
    additions: number | null;
    deletions: number | null;
    headSha: string | null;
    headBranch: string | null;
  }> {
    const parsed = this.splitRepoFullName(repoFullName);
    const data = await this.githubRequest<{
      number?: unknown;
      state?: unknown;
      merged?: unknown;
      merged_at?: unknown;
      title?: unknown;
      body?: unknown;
      changed_files?: unknown;
      additions?: unknown;
      deletions?: unknown;
      head?: { sha?: unknown; ref?: unknown };
    }>(
      organizationId,
      `/repos/${encodeURIComponent(parsed.owner)}/${encodeURIComponent(parsed.repo)}/pulls/${prNumber}`,
    );

    return {
      number: asOptionalNumber(data.number),
      state: asOptionalString(data.state),
      merged: typeof data.merged === 'boolean' ? data.merged : null,
      mergedAt: asOptionalString(data.merged_at),
      title: asOptionalString(data.title),
      body: asOptionalString(data.body),
      changedFiles: asOptionalNumber(data.changed_files),
      additions: asOptionalNumber(data.additions),
      deletions: asOptionalNumber(data.deletions),
      headSha: asOptionalString(data.head?.sha),
      headBranch: asOptionalString(data.head?.ref),
    };
  }

  async listCheckRuns(
    organizationId: string,
    repoFullName: string,
    ref: string,
  ): Promise<Array<{ name: string; conclusion: string | null }>> {
    const parsed = this.splitRepoFullName(repoFullName);
    const data = await this.githubRequest<{
      check_runs?: Array<{ name?: unknown; conclusion?: unknown }>;
    }>(
      organizationId,
      `/repos/${encodeURIComponent(parsed.owner)}/${encodeURIComponent(parsed.repo)}/commits/${encodeURIComponent(ref)}/check-runs`,
    );

    return (data.check_runs ?? [])
      .map((check) => ({
        name: typeof check.name === 'string' ? check.name.trim() : '',
        conclusion: typeof check.conclusion === 'string' ? check.conclusion : null,
      }))
      .filter((check) => check.name.length > 0);
  }

  private async persistInstallation(input: {
    organizationId: string;
    installationId: string;
    installerUserId: string | null;
  }): Promise<void> {
    const details = await this.fetchInstallation(input.installationId);
    const accountLogin = details.account?.login?.trim();
    if (!accountLogin) {
      throw new BadRequestException('GitHub installation is missing an account login');
    }

    const token = await this.createInstallationToken(input.installationId);
    const repos = await this.fetchInstallationRepos(token.token);
    const allowedRepoIds = [
      ...new Set(
        repos.flatMap((repo) => {
          const values = [repo.fullName];
          if (/^\d+$/.test(repo.id)) values.push(repo.id);
          return values;
        }),
      ),
    ];
    const encryptedToken = this.tokenEncryption.encrypt(JSON.stringify(token));

    const [existing] = await this.drizzle.db
      .select({ id: githubInstallations.id })
      .from(githubInstallations)
      .where(eq(githubInstallations.organizationId, input.organizationId))
      .limit(1);

    if (existing) {
      await this.drizzle.db
        .update(githubInstallations)
        .set({
          installationId: input.installationId,
          encryptedToken,
          accountLogin,
          allowedRepoIds,
          installerUserId: input.installerUserId,
          updatedAt: new Date(),
        })
        .where(eq(githubInstallations.id, existing.id));
      return;
    }

    await this.drizzle.db.insert(githubInstallations).values({
      organizationId: input.organizationId,
      installationId: input.installationId,
      encryptedToken,
      accountLogin,
      allowedRepoIds,
      installerUserId: input.installerUserId,
    });
  }

  private async handleInstallationEvent(payload: Record<string, unknown>): Promise<void> {
    const action = typeof payload.action === 'string' ? payload.action : '';
    const installationId = this.readInstallationId(payload);
    if (!installationId) return;

    if (action === 'deleted' || action === 'suspend') {
      await this.drizzle.db
        .delete(githubInstallations)
        .where(eq(githubInstallations.installationId, installationId));
      return;
    }

    if (action === 'created' || action === 'unsuspend') {
      const [existing] = await this.drizzle.db
        .select()
        .from(githubInstallations)
        .where(eq(githubInstallations.installationId, installationId))
        .limit(1);
      if (!existing) return;

      await this.persistInstallation({
        organizationId: existing.organizationId,
        installationId,
        installerUserId: existing.installerUserId,
      });
    }
  }

  private async handleInstallationRepositoriesEvent(
    payload: Record<string, unknown>,
  ): Promise<void> {
    const installationId = this.readInstallationId(payload);
    if (!installationId) return;

    const [existing] = await this.drizzle.db
      .select()
      .from(githubInstallations)
      .where(eq(githubInstallations.installationId, installationId))
      .limit(1);
    if (!existing) return;

    await this.persistInstallation({
      organizationId: existing.organizationId,
      installationId,
      installerUserId: existing.installerUserId,
    });
  }

  private async getInstallationToken(
    installationId: string,
    encryptedToken: string | null,
    rowId: string,
  ): Promise<string> {
    const cached = this.readCachedToken(encryptedToken);
    if (cached && Date.parse(cached.expiresAt) - Date.now() > INSTALLATION_TOKEN_REFRESH_SKEW_MS) {
      return cached.token;
    }

    const next = await this.createInstallationToken(installationId);
    await this.drizzle.db
      .update(githubInstallations)
      .set({
        encryptedToken: this.tokenEncryption.encrypt(JSON.stringify(next)),
        updatedAt: new Date(),
      })
      .where(eq(githubInstallations.id, rowId));
    return next.token;
  }

  private async createInstallationToken(
    installationId: string,
  ): Promise<GithubEncryptedTokenPayload> {
    const jwt = await this.createAppJwt();
    const data = await this.githubFetch<{ token?: string; expires_at?: string }>(
      `/app/installations/${encodeURIComponent(installationId)}/access_tokens`,
      jwt,
      { method: 'POST' },
    );
    if (!data.token || !data.expires_at) {
      throw new BadRequestException('Failed to create GitHub installation token');
    }
    return { token: data.token, expiresAt: data.expires_at };
  }

  private async fetchInstallation(installationId: string): Promise<GithubInstallationApi> {
    const jwt = await this.createAppJwt();
    return this.githubFetch<GithubInstallationApi>(
      `/app/installations/${encodeURIComponent(installationId)}`,
      jwt,
    );
  }

  private async fetchInstallationRepos(
    token: string,
    allowedRepoIds: string[] = [],
  ): Promise<GithubRepoSummary[]> {
    const items: GithubRepoSummary[] = [];
    let page = 1;

    while (page <= 10) {
      const data = await this.githubFetch<GithubInstallationRepositoriesApi>(
        `/installation/repositories?per_page=100&page=${page}`,
        token,
      );
      const repos = Array.isArray(data.repositories) ? data.repositories : [];
      for (const repo of repos) {
        const fullName = typeof repo.full_name === 'string' ? repo.full_name : '';
        if (!fullName) continue;
        if (
          allowedRepoIds.length > 0 &&
          !matchesAllowedGithubRepo({ id: repo.id, fullName }, allowedRepoIds)
        ) {
          continue;
        }
        items.push({
          id: String(repo.id ?? fullName),
          name: typeof repo.name === 'string' ? repo.name : fullName.split('/')[1] ?? fullName,
          fullName,
          private: repo.private === true,
          htmlUrl: typeof repo.html_url === 'string' ? repo.html_url : '',
          defaultBranch: typeof repo.default_branch === 'string' ? repo.default_branch : null,
          updatedAt: typeof repo.updated_at === 'string' ? repo.updated_at : null,
        });
      }
      if (repos.length < 100) break;
      page += 1;
    }

    return items;
  }

  async githubRequest<T>(
    organizationId: string,
    path: string,
    init: RequestInit = {},
  ): Promise<T> {
    const access = await this.getInstallationAccess(organizationId);
    if (!access) {
      throw new BadRequestException('GitHub App is not connected');
    }
    return this.githubFetch<T>(path, access.token, init);
  }

  private async getAppSlug(): Promise<string> {
    if (this.cachedAppSlug) return this.cachedAppSlug;
    const jwt = await this.createAppJwt();
    const app = await this.githubFetch<GithubAppInfo>('/app', jwt);
    if (!app.slug) {
      throw new BadRequestException('GitHub App slug is unavailable');
    }
    this.cachedAppSlug = app.slug;
    return app.slug;
  }

  private async createAppJwt(): Promise<string> {
    const now = Math.floor(Date.now() / 1000);
    const pkcs8 = createPrivateKey(this.privateKeyPem)
      .export({ type: 'pkcs8', format: 'pem' })
      .toString();
    const key = await importPKCS8(pkcs8, 'RS256');
    return new SignJWT({})
      .setProtectedHeader({ alg: 'RS256' })
      .setIssuedAt(now - 60)
      .setExpirationTime(now + 9 * 60)
      .setIssuer(this.appId)
      .sign(key);
  }

  private async githubFetch<T>(
    path: string,
    token: string,
    init: RequestInit = {},
  ): Promise<T> {
    const response = await fetch(`${GITHUB_API}${path}`, {
      ...init,
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: GITHUB_ACCEPT,
        'X-GitHub-Api-Version': GITHUB_API_VERSION,
        ...(init.headers ?? {}),
      },
    });
    const payload = (await response.json().catch(() => ({}))) as T;
    if (!response.ok) {
      this.logger.warn({
        code: 'GITHUB_API_REQUEST_FAILED',
        status: response.status,
        path,
      });
      throw new BadRequestException(`GitHub API request failed (${response.status})`);
    }
    return payload;
  }

  private verifyWebhookSignature(rawBody: Buffer, signature: string | undefined): void {
    if (!this.webhookSecret) {
      throw new UnauthorizedException('GitHub webhook secret is not configured');
    }
    if (!signature?.startsWith('sha256=')) {
      throw new UnauthorizedException('Missing GitHub webhook signature');
    }

    const expected = `sha256=${createHmac('sha256', this.webhookSecret).update(rawBody).digest('hex')}`;
    const expectedBuffer = Buffer.from(expected);
    const actualBuffer = Buffer.from(signature);
    if (
      expectedBuffer.length !== actualBuffer.length ||
      !timingSafeEqual(expectedBuffer, actualBuffer)
    ) {
      throw new UnauthorizedException('Invalid GitHub webhook signature');
    }
  }

  private parseWebhookPayload(rawBody: Buffer): Record<string, unknown> {
    try {
      return JSON.parse(rawBody.toString('utf8')) as Record<string, unknown>;
    } catch {
      throw new BadRequestException('Invalid GitHub webhook payload');
    }
  }

  private readInstallationId(payload: Record<string, unknown>): string | null {
    const installation = payload.installation;
    if (installation && typeof installation === 'object') {
      const id = (installation as { id?: unknown }).id;
      if (typeof id === 'number' || typeof id === 'string') return String(id);
    }
    return null;
  }

  private async findInstallation(organizationId: string) {
    const [row] = await this.drizzle.db
      .select()
      .from(githubInstallations)
      .where(eq(githubInstallations.organizationId, organizationId))
      .limit(1);
    return row ?? null;
  }

  private readCachedToken(encryptedToken: string | null): GithubEncryptedTokenPayload | null {
    if (!encryptedToken) return null;
    try {
      const parsed = JSON.parse(this.tokenEncryption.decrypt(encryptedToken)) as Partial<
        GithubEncryptedTokenPayload
      >;
      if (typeof parsed.token === 'string' && typeof parsed.expiresAt === 'string') {
        return { token: parsed.token, expiresAt: parsed.expiresAt };
      }
    } catch {
      return null;
    }
    return null;
  }


  private createState(
    organizationId: string,
    userId: string,
    returnTo?: GithubReturnTarget,
  ): string {
    const payload: GithubOAuthState = {
      v: 1,
      organizationId,
      userId,
      appUrl: this.appUrl,
      timestamp: Date.now(),
      nonce: randomBytes(12).toString('hex'),
      returnTo,
    };
    const encodedPayload = Buffer.from(JSON.stringify(payload)).toString('base64url');
    const signature = createHmac('sha256', this.hmacSecret).update(encodedPayload).digest('hex');
    return `${encodedPayload}.${signature}`;
  }

  private parseState(stateParam: string): GithubOAuthState {
    const [encodedPayload, signature] = stateParam.split('.');
    if (!encodedPayload || !signature) {
      throw new BadRequestException('Invalid OAuth state');
    }

    const expected = createHmac('sha256', this.hmacSecret).update(encodedPayload).digest('hex');
    const expectedBuffer = Buffer.from(expected, 'hex');
    const actualBuffer = Buffer.from(signature, 'hex');
    if (
      expectedBuffer.length !== actualBuffer.length ||
      !timingSafeEqual(expectedBuffer, actualBuffer)
    ) {
      throw new BadRequestException('Invalid OAuth state signature');
    }

    let parsed: Partial<GithubOAuthState>;
    try {
      parsed = JSON.parse(
        Buffer.from(encodedPayload, 'base64url').toString('utf-8'),
      ) as Partial<GithubOAuthState>;
    } catch {
      throw new BadRequestException('Invalid OAuth state payload');
    }

    if (!parsed.organizationId || !parsed.userId || !parsed.timestamp || !parsed.nonce) {
      throw new BadRequestException('Invalid OAuth state payload');
    }

    if (Date.now() - parsed.timestamp > STATE_TTL_MS) {
      throw new BadRequestException('OAuth state expired');
    }

    return {
      ...(parsed as GithubOAuthState),
      returnTo: parseGithubReturnTarget(parsed.returnTo),
    };
  }

  private tryParseReturnTo(stateParam: string): GithubReturnTarget | undefined {
    try {
      return this.parseState(stateParam).returnTo;
    } catch {
      return undefined;
    }
  }

  private resolveSuccessRedirect(returnTo?: GithubReturnTarget): string {
    if (returnTo === 'mobile') {
      return 'collabute-mobile://integrations/oauth-complete?provider=github&status=success';
    }
    if (returnTo === 'web') {
      return `${this.frontendUrl}/app/integrations?provider=github&status=success`;
    }
    if (returnTo === 'desktop') {
      return 'collabute://open?integration=github&status=success';
    }
    return `${this.appUrl}/auth/oauth/complete?provider=github&status=success`;
  }

  private get frontendUrl(): string {
    return (
      this.configService.get('FRONTEND_URL') ??
      this.configService.get('LANDING_URL') ??
      'http://localhost:3000'
    ).replace(/\/+$/, '');
  }

  private async assertOrganizationExists(organizationId: string): Promise<void> {
    const [row] = await this.drizzle.db
      .select({ id: organization.id })
      .from(organization)
      .where(eq(organization.id, organizationId))
      .limit(1);
    if (!row) {
      throw new BadRequestException('Organization not found');
    }
  }

  private async resolveInstallerUserId(userId: string): Promise<string | null> {
    return userId || null;
  }

  private normalizePem(value: string): string {
    return value.replace(/\\n/g, '\n').trim();
  }

  private splitRepoFullName(repoFullName: string): { owner: string; repo: string } {
    const [owner, repo] = repoFullName.trim().split('/');
    if (!owner || !repo) {
      throw new BadRequestException('Use owner/name.');
    }
    return { owner, repo };
  }
}

function asOptionalString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value : null;
}

function asOptionalNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}
