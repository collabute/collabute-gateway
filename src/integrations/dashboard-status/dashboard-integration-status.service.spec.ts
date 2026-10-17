import { DashboardIntegrationStatusService } from './dashboard-integration-status.service';

describe('DashboardIntegrationStatusService', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('loads every available provider in one aggregate operation', async () => {
    const google = { isConnected: jest.fn().mockResolvedValue({ connected: true }) };
    const microsoft = { isConnected: jest.fn().mockResolvedValue({ connected: false }) };
    const linear = {
      getWorkspaceStatus: jest.fn().mockResolvedValue({ isConnected: true }),
    };
    const jira = {
      getWorkspaceStatus: jest.fn().mockResolvedValue({ isConnected: false }),
    };
    const vercel = { getStatus: jest.fn().mockResolvedValue({ isConnected: true }) };
    const github = { getStatus: jest.fn().mockResolvedValue({ isConnected: true, connected: true }) };
    const posthog = { getStatus: jest.fn().mockResolvedValue({ connected: true }) };
    const notion = { getStatus: jest.fn().mockResolvedValue({ connected: true }) };
    const caldav = {
      getStatus: jest.fn().mockResolvedValue({ connected: true, accountCount: 1 }),
    };
    const calendly = { getStatus: jest.fn().mockResolvedValue({ connected: false }) };
    const calcom = { getStatus: jest.fn().mockResolvedValue({ connected: true }) };
    const team = { listIntegrationSettings: jest.fn().mockResolvedValue([]) };
    const config = {
      get: jest.fn((key: string) => {
        if (key === 'COMMUNICATION_SERVICE_URL') return 'https://communication.test/';
        if (key === 'INTERNAL_SERVICE_KEY') return 'internal-secret';
        return undefined;
      }),
    };
    const fetchMock = jest
      .spyOn(global, 'fetch')
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ isConnected: true, workspaceName: 'Collabute' }), {
          status: 200,
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ connected: true, tenantName: 'Collabute' }), {
          status: 200,
        }),
      );

    const service = new DashboardIntegrationStatusService(
      google as never,
      microsoft as never,
      linear as never,
      jira as never,
      vercel as never,
      github as never,
      posthog as never,
      notion as never,
      caldav as never,
      calendly as never,
      calcom as never,
      team as never,
      config as never,
    );

    const result = await service.getStatus({
      userId: 'user-1',
      organizationId: 'org-1',
      role: 'admin',
    });

    expect(result).toMatchObject({
      google: { connected: true },
      gmail: { available: false, connected: false },
      outlook: { connected: false },
      linear: { isConnected: true },
      jira: { isConnected: false },
      slack: { isConnected: true },
      teams: { connected: true },
      vercel: { isConnected: true },
      github: { isConnected: true, connected: true },
      posthog: { connected: true },
      notion: { connected: true },
      caldav: { connected: true, accountCount: 1 },
      calendly: { connected: false },
      calcom: { connected: true },
    });
    expect(team.listIntegrationSettings).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock).toHaveBeenCalledWith(
      'https://communication.test/internal/slack/status',
      expect.objectContaining({
        headers: expect.objectContaining({
          'x-internal-service-key': 'internal-secret',
          'x-organization-id': 'org-1',
        }),
      }),
    );
  });
});
