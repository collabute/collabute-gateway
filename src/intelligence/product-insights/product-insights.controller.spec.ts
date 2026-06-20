import { GATEWAY_ANALYTICS_EVENTS } from '@/intelligence/analytics/collabute-analytics';
import type { RequestUser } from '@/identity/session/types';
import { ProductInsightsController } from './product-insights.controller';

describe('ProductInsightsController', () => {
  const analyticsMock = {
    isEnabled: jest.fn().mockReturnValue(true),
    capture: jest.fn(),
  };
  const insightsServiceMock = {
    getInsight: jest.fn(),
  };

  const user = {
    id: 'user_123',
    activeOrganizationId: 'org_123',
  } as RequestUser;

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('tracks detail fetches as displays without counting them as clicks', async () => {
    insightsServiceMock.getInsight.mockResolvedValue({
      id: 'insight_123',
      insightType: 'pain_point',
    });

    const controller = new ProductInsightsController(
      insightsServiceMock as never,
      analyticsMock as never,
    );

    await controller.getInsight(user, 'insight_123');

    expect(analyticsMock.capture).toHaveBeenCalledTimes(1);
    expect(analyticsMock.capture).toHaveBeenCalledWith(
      expect.objectContaining({
        event: GATEWAY_ANALYTICS_EVENTS.INSIGHT_DISPLAYED,
        distinctId: 'user_123',
        groups: { organization: 'org_123' },
        properties: expect.objectContaining({
          organizationId: 'org_123',
          surface: 'insight_detail',
          insightId: 'insight_123',
          insightType: 'pain_point',
        }),
      }),
    );
  });
});
