import type { RequestUser } from '@/identity/session/types';
import { LinearController } from '@/integrations/linear/linear.controller';
import type { LinearOAuthService } from '@/integrations/linear/linear-oauth.service';
import type { LinearAgentService } from '@/integrations/linear/linear-agent.service';
import { JiraController } from '@/integrations/jira/jira.controller';
import type { JiraOAuthService } from '@/integrations/jira/jira-oauth.service';
import { VercelController } from '@/integrations/vercel/vercel.controller';
import type { VercelOAuthService } from '@/integrations/vercel/vercel-oauth.service';
import type { PermissionsService } from '@/identity/permissions/permissions.service';
import type { ConfigService } from '@/core/config/config.service';
import type { EntitlementService } from '@/commerce/billing/entitlement.service';

describe('OAuth controllers web return', () => {
  const user = {
    id: 'user-1',
    activeOrganizationId: 'org-1',
    membership: { organizationId: 'org-1', role: 'owner' },
  } as RequestUser;

  it('passes returnTo=web to Linear state creation', async () => {
    const oauth = {
      isConfigured: jest.fn(() => true),
      getUserInstallUrl: jest.fn(() => 'https://linear.example'),
    } as unknown as LinearOAuthService;
    const entitlementService = {
      getEntitlement: jest.fn(async () => ({ gates: { canUsePremiumIntegrations: true } })),
    } as unknown as EntitlementService;
    const controller = new LinearController(
      oauth,
      {} as LinearAgentService,
      {} as PermissionsService,
      {} as ConfigService,
      entitlementService,
    );

    await controller.getUserOAuthUrl(user, 'web');

    expect(oauth.getUserInstallUrl).toHaveBeenCalledWith('org-1', 'user-1', {
      returnTo: 'web',
    });
  });

  it('passes returnTo=web to Jira state creation', () => {
    const oauth = {
      isConfigured: jest.fn(() => true),
      getInstallUrl: jest.fn(() => 'https://jira.example'),
    } as unknown as JiraOAuthService;
    const controller = new JiraController(oauth, {} as PermissionsService);

    controller.getOAuthUrl(user, 'web');

    expect(oauth.getInstallUrl).toHaveBeenCalledWith('org-1', 'user-1', {
      returnTo: 'web',
    });
  });

  it('passes returnTo=web to Vercel state creation', async () => {
    const oauth = {
      getMissingConfiguration: jest.fn(() => []),
      getInstallUrl: jest.fn(() => 'https://vercel.example'),
    } as unknown as VercelOAuthService;
    const permissions = {
      canManageIntegration: jest.fn(async () => true),
    } as unknown as PermissionsService;
    const controller = new VercelController(permissions, oauth);

    await controller.getOAuthUrl(user, 'web');

    expect(oauth.getInstallUrl).toHaveBeenCalledWith('org-1', 'user-1', {
      returnTo: 'web',
    });
  });
});
