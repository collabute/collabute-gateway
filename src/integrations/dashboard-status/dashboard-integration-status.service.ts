import { Injectable } from '@nestjs/common';
import { ConfigService } from '@/core/config/config.service';
import { TeamService } from '@/identity/team/team.service';
import type { IntegrationSettingsResponse } from '@/identity/team/team.types';
import { GoogleOAuthService } from '@/integrations/google-oauth/google-oauth.service';
import { JiraOAuthService } from '@/integrations/jira/jira-oauth.service';
import { LinearOAuthService } from '@/integrations/linear/linear-oauth.service';
import { MicrosoftOAuthService } from '@/integrations/microsoft-oauth/microsoft-oauth.service';
import { NotionOauthService } from '@/integrations/notion/notion-oauth.service';
import { PosthogMcpOAuthService } from '@/integrations/posthog-mcp/posthog-mcp-oauth.service';
import { VercelOAuthService } from '@/integrations/vercel/vercel-oauth.service';
import { GithubAppService } from '@/integrations/github/github-app.service';
import { CaldavService } from '@/integrations/caldav/caldav.service';
import { CalendlyOAuthService } from '@/integrations/calendly-oauth/calendly-oauth.service';
import { CalcomOAuthService } from '@/integrations/calcom-oauth/calcom-oauth.service';

type StatusRecord = Record<string, unknown>;

type DashboardStatusInput = {
  userId: string;
  organizationId: string;
  role: string;
};

const statusUnavailable = (): StatusRecord => ({
  available: false,
  connected: false,
  warnings: ['Status temporarily unavailable'],
});

@Injectable()
export class DashboardIntegrationStatusService {
  constructor(
    private readonly google: GoogleOAuthService,
    private readonly microsoft: MicrosoftOAuthService,
    private readonly linear: LinearOAuthService,
    private readonly jira: JiraOAuthService,
    private readonly vercel: VercelOAuthService,
    private readonly github: GithubAppService,
    private readonly posthog: PosthogMcpOAuthService,
    private readonly notion: NotionOauthService,
    private readonly caldav: CaldavService,
    private readonly calendly: CalendlyOAuthService,
    private readonly calcom: CalcomOAuthService,
    private readonly team: TeamService,
    private readonly config: ConfigService,
  ) {}

  async getStatus(input: DashboardStatusInput): Promise<Record<string, StatusRecord>> {
    const settingsPromise = this.team
      .listIntegrationSettings(input.organizationId)
      .catch((): IntegrationSettingsResponse[] => []);
    const statusesPromise = Promise.all([
      this.safeStatus(() => this.google.isConnected(input.userId)),
      this.safeStatus(() => this.microsoft.isConnected(input.userId)),
      this.safeStatus(() => this.linear.getWorkspaceStatus(input.organizationId)),
      this.safeStatus(() => this.jira.getWorkspaceStatus(input.organizationId)),
      this.safeStatus(() => this.getCommunicationStatus('slack', input.organizationId)),
      this.safeStatus(() => this.getCommunicationStatus('teams', input.organizationId)),
      this.safeStatus(() => this.vercel.getStatus(input.organizationId)),
      this.safeStatus(() => this.github.getStatus(input.organizationId)),
      this.safeStatus(() => this.posthog.getStatus(input.organizationId)),
      this.safeStatus(() => this.notion.getStatus(input.userId)),
      this.safeStatus(() => this.caldav.getStatus(input.userId)),
      this.safeStatus(() => this.calendly.getStatus(input.userId)),
      this.safeStatus(() => this.calcom.getStatus(input.userId)),
    ]);

    const [settings, statuses] = await Promise.all([settingsPromise, statusesPromise] as const);
    const [
      google,
      outlook,
      linear,
      jira,
      slack,
      teams,
      vercel,
      github,
      posthog,
      notion,
      caldav,
      calendly,
      calcom,
    ] = statuses;

    const allowed = (integrationType: string) => {
      const setting = settings.find((item) => item.integrationType === integrationType);
      if (!setting) return true;
      if (!setting.enabled) return false;
      return setting.allowedRoles.length === 0 || setting.allowedRoles.includes(input.role);
    };
    const visible = (integrationType: string, status: StatusRecord) =>
      allowed(integrationType) ? status : { available: false, connected: false };

    return {
      google,
      // Gmail is not deployed in the production gateway yet. Marking it
      // unavailable prevents the dashboard from turning a routed 404 into a
      // false "disconnected" state.
      gmail: { available: false, connected: false },
      outlook,
      linear: visible('linear', linear),
      jira: visible('jira', jira),
      slack: visible('slack', slack),
      teams: visible('microsoft_teams', teams),
      vercel: visible('vercel', vercel),
      github: visible('github', github),
      posthog: visible('posthog', posthog),
      notion,
      caldav,
      calendly,
      calcom,
    };
  }

  private async safeStatus(load: () => Promise<unknown>): Promise<StatusRecord> {
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      const value = await Promise.race([
        load(),
        new Promise<never>((_, reject) => {
          timeout = setTimeout(() => reject(new Error('Integration status timed out')), 3_000);
        }),
      ]);
      return value && typeof value === 'object' ? (value as StatusRecord) : statusUnavailable();
    } catch {
      return statusUnavailable();
    } finally {
      if (timeout) clearTimeout(timeout);
    }
  }

  private async getCommunicationStatus(
    provider: 'slack' | 'teams',
    organizationId: string,
  ): Promise<StatusRecord> {
    const baseUrl = this.config.get('COMMUNICATION_SERVICE_URL');
    const internalKey = this.config.get('INTERNAL_SERVICE_KEY');
    if (!baseUrl || !internalKey) {
      throw new Error('Communication service is not configured');
    }

    const response = await fetch(`${baseUrl.replace(/\/+$/, '')}/internal/${provider}/status`, {
      headers: {
        'x-internal-service-key': internalKey,
        'x-organization-id': organizationId,
      },
      signal: AbortSignal.timeout(3_000),
    });
    if (!response.ok) {
      throw new Error(`${provider} status returned ${response.status}`);
    }
    return (await response.json()) as StatusRecord;
  }
}
