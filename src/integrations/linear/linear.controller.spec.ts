import type { ConfigService } from '@/core/config/config.service';
import type { EntitlementService } from '@/commerce/billing/entitlement.service';
import type { PermissionsService } from '@/identity/permissions/permissions.service';
import type { RequestUser } from '@/identity/session/types';
import type { LinearAgentService } from './linear-agent.service';
import type { LinearOAuthService } from './linear-oauth.service';
import { LinearController } from './linear.controller';

describe('LinearController premium connect gate', () => {
  it('returns an actionable paid-plan error before starting OAuth for a Free workspace', async () => {
    const oauthService = {
      isConfigured: jest.fn().mockReturnValue(true),
      getUserInstallUrl: jest.fn(),
    } as unknown as LinearOAuthService;
    const entitlementService = {
      getEntitlement: jest.fn().mockResolvedValue({
        gates: {
          canUsePremiumIntegrations: false,
          reason: 'PREMIUM_FEATURE_REQUIRES_PAID_PLAN',
        },
      }),
    } as unknown as EntitlementService;
    const controller = new LinearController(
      oauthService,
      {} as LinearAgentService,
      {} as PermissionsService,
      {} as ConfigService,
      entitlementService,
    );
    const user = {
      id: 'user-1',
      activeOrganizationId: 'org-free',
    } as RequestUser;

    await expect(controller.getUserOAuthUrl(user, 'web')).rejects.toMatchObject({
      status: 403,
      response: {
        code: 'PREMIUM_FEATURE_REQUIRES_PAID_PLAN',
        message: 'This feature requires a paid plan. Upgrade to Teams to continue.',
      },
    });
    expect(oauthService.getUserInstallUrl).not.toHaveBeenCalled();
  });
});
