import { ForbiddenException } from '@nestjs/common';
import type { McpAuthContext } from './mcp.types';
import { McpRegistryService, McpScopeError } from './mcp-registry.service';
import { DEFAULT_AGENT_TOKEN_SCOPES } from '@/agent/agent-tokens/agent-tokens.service';
import { McpConnectorToolsService } from '@/integrations/mcp-connectors/mcp-connector-tools.service';
import {
  RemoteMcpResponseTooLargeError,
  RemoteMcpTimeoutError,
} from '@/integrations/mcp-connectors/remote-mcp.client';
import { createConnectorFixture } from '../../../test/mocks/mcp-connectors-fixture';
import { FakeUserMemoryStore } from '../../../test/mocks/user-memory-store.fake';
import { UserMemoryService } from '@/intelligence/user-memory/user-memory.service';

jest.mock('@paralleldrive/cuid2', () => ({
  createId: () => 'mock_id',
}));

jest.mock('@/intelligence/context-graph/services/memory-injector.service', () => ({
  MemoryInjectorService: class MemoryInjectorService {},
}));

function createService(overrides?: {
  retrieval?: {
    search: (...args: unknown[]) => unknown | Promise<unknown>;
  };
  drizzle?: { db: { select: (...args: unknown[]) => unknown } };
  permissions?: {
    hasPermission: (...args: unknown[]) => boolean;
    getEffectivePermissions?: (...args: unknown[]) => readonly string[];
    canUseIntegration?: (...args: unknown[]) => boolean | Promise<boolean>;
  };
  posthog?: {
    isReady: (...args: unknown[]) => boolean | Promise<boolean>;
    callAllowedTool: (...args: unknown[]) => unknown | Promise<unknown>;
    getProjects: (...args: unknown[]) => unknown | Promise<unknown>;
  };
  vercel?: {
    getStatus: (...args: unknown[]) => { isConnected: boolean } | Promise<{ isConnected: boolean }>;
    getAccessToken?: (...args: unknown[]) => string | null | Promise<string | null>;
  };
  github?: {
    getStatus: (...args: unknown[]) => { isConnected: boolean } | Promise<{ isConnected: boolean }>;
    getInstallationAccess?: (...args: unknown[]) => unknown | Promise<unknown>;
    listRepos?: (...args: unknown[]) => unknown | Promise<unknown>;
    githubRequest?: (...args: unknown[]) => unknown | Promise<unknown>;
  };
  gmail?: {
    getAgentStatus: (
      ...args: unknown[]
    ) => { connected: boolean } | Promise<{ connected: boolean }>;
    getProfileForAgent?: (...args: unknown[]) => unknown | Promise<unknown>;
  };
  config?: { get: (key: string) => string | undefined };
  connectorTools?: Record<string, unknown>;
  userMemory?: UserMemoryService;
  agentMessages?: { send: (...args: unknown[]) => unknown | Promise<unknown> };
}) {
  const drizzle =
    overrides?.drizzle ??
    ({
      db: {
        select: () => ({
          from: () => ({
            where: () => ({
              limit: async () => [],
            }),
          }),
        }),
      },
    } as const);
  const permissions =
    overrides?.permissions ??
    ({
      hasPermission: () => false,
      getEffectivePermissions: () => [],
      canUseIntegration: () => true,
    } as const);
  const posthog =
    overrides?.posthog ??
    ({
      isReady: async () => false,
      callAllowedTool: async () => ({}),
      getProjects: async () => [],
    } as const);
  const vercel =
    overrides?.vercel ??
    ({
      getStatus: async () => ({ isConnected: false }),
      getAccessToken: async () => null,
    } as const);
  const github =
    overrides?.github ??
    ({
      getStatus: async () => ({ isConnected: false }),
      getInstallationAccess: async () => null,
      listRepos: async () => [],
      githubRequest: async () => ({}),
    } as const);
  const config = overrides?.config ?? ({ get: () => undefined } as const);
  const gmail =
    overrides?.gmail ??
    ({
      getAgentStatus: async () => ({ connected: false }),
      getProfileForAgent: async () => ({}),
    } as const);

  return new McpRegistryService(
    {} as never,
    (overrides?.retrieval ?? {}) as never,
    drizzle as never,
    permissions as never,
    vercel as never,
    github as never,
    {} as never,
    {} as never,
    posthog as never,
    {} as never,
    {} as never,
    {} as never,
    gmail as never,
    config as never,
    (overrides?.connectorTools ?? {
      listProviders: () => [],
      listToolsForUser: async () => [],
      resolveName: () => null,
    }) as never,
    (overrides?.userMemory ?? {}) as never,
    (overrides?.agentMessages ?? {}) as never,
  );
}

function auth(scopes: string[]): McpAuthContext {
  return {
    tokenId: 'tok_1',
    userId: 'usr_1',
    organizationId: 'org_1',
    scopes,
  };
}

describe('McpRegistryService meeting tools', () => {
  it('includes meeting tools in tools/list when meeting:read is granted', () => {
    const service = createService();
    const tools = service.listTools(['meeting:read']).tools.map((tool) => tool.name);

    expect(tools).toContain('meeting.list_recent');
    expect(tools).toContain('meeting.get');
    expect(tools).toContain('meeting.get_transcript');
    expect(tools).not.toContain('meeting.delete');
  });

  it('exposes meeting deletion only with write scope and marks it destructive', () => {
    const service = createService();
    const tool = service
      .listTools(['meeting:write'])
      .tools.find((candidate) => candidate.name === 'meeting.delete');

    expect(tool).toBeDefined();
    expect(tool?.annotations).toEqual(
      expect.objectContaining({
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
      }),
    );
  });

  it('accepts transcript-ready meetings in the recent meeting status filter', () => {
    const service = createService();
    const tool = service
      .listTools(['meeting:read'])
      .tools.find((candidate) => candidate.name === 'meeting.list_recent');
    const inputSchema = tool?.inputSchema as
      | { properties?: { statuses?: { items?: { enum?: string[] } } } }
      | undefined;
    const statusesProperty = inputSchema?.properties?.statuses as
      | { items?: { enum?: string[] } }
      | undefined;

    expect(statusesProperty?.items?.enum).toContain('TRANSCRIPT_READY');
  });

  it('hides meeting tools in tools/list when meeting:read is missing', () => {
    const service = createService();
    const tools = service.listTools(['memory:read']).tools.map((tool) => tool.name);

    expect(tools).not.toContain('meeting.list_recent');
    expect(tools).not.toContain('meeting.get');
    expect(tools).not.toContain('meeting.get_transcript');
  });

  it('rejects meeting read tools when meeting:read scope is missing', async () => {
    const service = createService();

    await expect(
      service.callTool({
        name: 'meeting.list_recent',
        args: {},
        auth: auth(['memory:read']),
      }),
    ).rejects.toBeInstanceOf(McpScopeError);
  });

  it('rejects meeting proposal tool when write:propose scope is missing', async () => {
    const service = createService();

    await expect(
      service.callTool({
        name: 'meeting.propose_task_from_meeting',
        args: { meetingId: 'mtg_1', title: 'Create task' },
        auth: auth(['meeting:read']),
      }),
    ).rejects.toBeInstanceOf(McpScopeError);
  });

  it('rejects meeting deletion when meeting:write scope is missing', async () => {
    const service = createService();

    await expect(
      service.callTool({
        name: 'meeting.delete',
        args: { meetingId: 'mtg_1' },
        auth: auth(['meeting:read']),
      }),
    ).rejects.toBeInstanceOf(McpScopeError);
  });

  it('deletes an exact meeting through the permission-checked meeting service route', async () => {
    const queryResponses: unknown[][] = [
      [
        {
          id: 'mem_1',
          userId: 'usr_1',
          organizationId: 'org_1',
          role: 'admin',
          createdAt: new Date('2026-01-01T00:00:00.000Z'),
        },
      ],
      [{ id: 'mtg_1', title: 'Weekly sync' }],
    ];
    const queryBuilder = {
      from: () => queryBuilder,
      where: () => queryBuilder,
      limit: async () => queryResponses.shift() ?? [],
    };
    const originalFetch = globalThis.fetch;
    globalThis.fetch = jest.fn().mockResolvedValue(new Response(null, { status: 200 }));

    try {
      const service = createService({
        drizzle: { db: { select: () => queryBuilder } },
        permissions: {
          hasPermission: () => true,
          getEffectivePermissions: () => ['meeting:delete'],
        },
        config: {
          get: (key) =>
            key === 'INTERNAL_SERVICE_KEY'
              ? 'a'.repeat(32)
              : key === 'MEETING_SERVICE_URL'
                ? 'http://meeting-service'
                : undefined,
        },
      });

      const result = await service.callTool({
        name: 'meeting.delete',
        args: { meetingId: 'mtg_1' },
        auth: auth(['meeting:write']),
      });

      expect(result.isError).toBe(false);
      expect(result.data).toEqual({
        deleted: true,
        meetingId: 'mtg_1',
        title: 'Weekly sync',
      });
      expect(globalThis.fetch).toHaveBeenCalledWith(
        'http://meeting-service/meetings/mtg_1',
        expect.objectContaining({
          method: 'DELETE',
          headers: expect.objectContaining({
            'x-collabute-internal-context': expect.any(String),
          }),
        }),
      );
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('validates meeting transcript pagination bounds', async () => {
    const service = createService();

    await expect(
      service.callTool({
        name: 'meeting.get_transcript',
        args: { meetingId: 'mtg_1', limit: 500 },
        auth: auth(['meeting:read']),
      }),
    ).rejects.toThrow();
  });

  it('dispatches meeting.list_recent with default args when scope is granted', async () => {
    const queryResponses: unknown[][] = [[{ role: 'member' }], []];
    const queryBuilder = {
      from: () => queryBuilder,
      where: () => queryBuilder,
      orderBy: () => queryBuilder,
      limit: async () => (queryResponses.shift() ?? []) as unknown[],
    };

    const service = createService({
      drizzle: {
        db: {
          select: () => queryBuilder,
        },
      },
      permissions: {
        hasPermission: () => true,
      },
    });

    const result = await service.callTool({
      name: 'meeting.list_recent',
      args: {},
      auth: auth(['meeting:read']),
    });

    expect(result.isError).toBe(false);
    const data = result.data as { count: number; items: unknown[] };
    expect(data.count).toBe(0);
    expect(data.items).toEqual([]);
  });

  it('returns meeting detail when optional graph memory has not been indexed yet', async () => {
    const queryResponses: unknown[][] = [
      [{ role: 'member' }],
      [
        {
          id: 'mtg_1',
          title: 'Cold Email Campaign Launch',
          status: 'FAILED',
          scheduledStart: null,
          scheduledEnd: null,
          actualStart: new Date('2026-07-28T10:03:36.084Z'),
          actualEnd: new Date('2026-07-28T11:10:08.137Z'),
          qualityScore: null,
        },
      ],
      [{ count: 1 }],
      [{ id: 'tx_1', meetingId: 'mtg_1' }],
      [{ summary: 'Launch plan summary', topics: [] }],
      [
        {
          id: 'membership_1',
          organizationId: 'org_1',
          userId: 'usr_1',
          role: 'member',
          createdAt: new Date('2026-01-01T00:00:00.000Z'),
        },
      ],
      [],
    ];
    const nextBuilder = () => {
      const rows = queryResponses.shift() ?? [];
      const builder = {
        from: () => builder,
        where: () => builder,
        orderBy: () => builder,
        limit: async () => rows,
        then: (resolve: (value: unknown[]) => unknown, reject?: (reason: unknown) => unknown) =>
          Promise.resolve(rows).then(resolve, reject),
      };
      return builder;
    };
    const service = createService({
      retrieval: {
        search: async () => {
          throw new Error('Meeting not found in graph');
        },
      },
      drizzle: { db: { select: nextBuilder } },
      permissions: {
        hasPermission: () => true,
        getEffectivePermissions: () => ['meeting:view'],
      },
    });

    const result = await service.callTool({
      name: 'meeting.get',
      args: { meetingId: 'mtg_1', query: 'launch plan' },
      auth: auth(['meeting:read']),
    });

    expect(result.isError).toBe(false);
    expect(result.data).toMatchObject({
      meeting: {
        meetingId: 'mtg_1',
        title: 'Cold Email Campaign Launch',
        hasTranscript: true,
        hasSummary: true,
      },
      summary: { text: 'Launch plan summary' },
      evidence: { memoryItems: [] },
      diagnostics: { memoryEvidenceAvailable: false },
    });
  });

  it('lists guidance resources and templates', () => {
    const service = createService();
    const resources = service.listResources().resources.map((resource) => resource.uri);
    const templates = service
      .listResourceTemplates()
      .resourceTemplates.map((template) => template.uriTemplate);

    expect(resources).toContain('collabute://capabilities');
    expect(resources).toContain('collabute://playbooks');
    expect(resources).toContain('collabute://tool-guidance');
    expect(templates).toContain('collabute://playbooks/{workflow}');
    expect(templates).toContain('collabute://tool-guidance/{toolName}');
  });

  it('reads playbook and tool guidance resources', () => {
    const service = createService();

    const playbookResource = service.readResource('collabute://playbooks/meeting-to-task');
    const playbookText = (playbookResource.contents as Array<{ text: string }>)[0]?.text;
    expect(playbookText).toContain('meeting.propose_task_from_meeting');

    const toolResource = service.readResource('collabute://tool-guidance/meeting.get');
    const toolText = (toolResource.contents as Array<{ text: string }>)[0]?.text;
    expect(toolText).toContain('meetingId');
    expect(toolText).toContain('meeting:read');
  });
});

describe('McpRegistryService PostHog tools', () => {
  it('allows project-scoped tools to use the configured default project', () => {
    const service = createService();
    const tool = service
      .listTools(['posthog:read'])
      .tools.find((candidate) => candidate.name === 'posthog.run_query');
    const inputSchema = tool?.inputSchema as { required?: string[] } | undefined;

    expect(inputSchema?.required).toEqual(['query']);
  });

  it('hides PostHog tools when the user cannot use the integration', async () => {
    const service = createService({
      permissions: {
        hasPermission: () => true,
        canUseIntegration: async () => false,
      },
      posthog: {
        isReady: async () => true,
        callAllowedTool: async () => ({}),
        getProjects: async () => [{ id: '305636', name: 'Collabute-Desktop' }],
      },
    });

    const tools = (await service.listToolsForAuth(auth(['posthog:read']))).tools.map(
      (tool) => tool.name,
    );

    expect(tools.some((tool) => tool.startsWith('posthog.'))).toBe(false);
  });

  it('rejects PostHog tool execution when the user cannot use the integration', async () => {
    const service = createService({
      permissions: {
        hasPermission: () => true,
        canUseIntegration: async () => false,
      },
      posthog: {
        isReady: async () => true,
        callAllowedTool: async () => ({}),
        getProjects: async () => [{ id: '305636', name: 'Collabute-Desktop' }],
      },
    });

    await expect(
      service.callTool({
        name: 'posthog.list_projects',
        args: {},
        auth: auth(['posthog:read']),
      }),
    ).rejects.toThrow('You do not have access to posthog integration');
  });
});

describe('McpRegistryService GitHub tools', () => {
  afterEach(() => {
    jest.restoreAllMocks();
    delete (global as Record<string, unknown>).fetch;
  });

  function dbWithSelectResults(results: unknown[][]) {
    const queryBuilder = {
      from: () => queryBuilder,
      where: () => queryBuilder,
      orderBy: () => queryBuilder,
      limit: async () => (results.shift() ?? []) as unknown[],
    };

    return {
      db: {
        select: () => queryBuilder,
      },
    };
  }

  it('rejects issue searches outside the connected repository allowlist', async () => {
    const githubRequest = jest.fn();
    const service = createService({
      drizzle: dbWithSelectResults([[{ role: 'member' }]]),
      github: {
        getStatus: async () => ({ isConnected: true }),
        getInstallationAccess: async () => ({
          installationId: '1',
          accountLogin: 'collabute',
          token: 'install-token',
          allowedRepoIds: ['collabute/allowed-repo'],
          allowedRepositories: ['collabute/allowed-repo'],
        }),
        githubRequest,
      },
    });

    await expect(
      service.callTool({
        name: 'github.search_issues',
        args: {
          query: 'bug',
          repository: 'collabute/private-repo',
        },
        auth: auth(['github:read']),
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);

    expect(githubRequest).not.toHaveBeenCalled();
  });

  it('adds the allowed repository qualifier before calling GitHub search', async () => {
    const githubRequest = jest.fn().mockResolvedValue({ total_count: 0, items: [] });
    const service = createService({
      drizzle: dbWithSelectResults([[{ role: 'member' }]]),
      github: {
        getStatus: async () => ({ isConnected: true }),
        getInstallationAccess: async () => ({
          installationId: '1',
          accountLogin: 'collabute',
          token: 'install-token',
          allowedRepoIds: ['collabute/allowed-repo'],
          allowedRepositories: ['collabute/allowed-repo'],
        }),
        githubRequest,
      },
    });

    const result = await service.callTool({
      name: 'github.search_issues',
      args: {
        query: 'bug',
        repository: 'Collabute/Allowed-Repo',
      },
      auth: auth(['github:read']),
    });

    expect(result.isError).toBe(false);
    const requestedPath = githubRequest.mock.calls[0][1] as string;
    const query = new URL(`https://api.github.com${requestedPath}`).searchParams.get('q');
    expect(query).toContain('repo:collabute/allowed-repo');
  });
});

describe('McpRegistryService integration tool filtering', () => {
  it('exposes Gmail tools only for a connected user with gmail:read', async () => {
    const service = createService({
      permissions: {
        hasPermission: () => true,
        canUseIntegration: async () => true,
      },
      gmail: {
        getAgentStatus: async () => ({ connected: true }),
      },
    });

    const tools = (await service.listToolsForAuth(auth(['gmail:read']))).tools.map(
      (tool) => tool.name,
    );

    expect(tools).toEqual(expect.arrayContaining(['gmail.search_messages', 'gmail.get_thread']));
  });

  it('hides Gmail tools when the authenticated user has no Gmail connection', async () => {
    const service = createService({
      permissions: {
        hasPermission: () => true,
        canUseIntegration: async () => true,
      },
      gmail: {
        getAgentStatus: async () => ({ connected: false }),
      },
    });

    const tools = (await service.listToolsForAuth(auth(['gmail:read']))).tools.map(
      (tool) => tool.name,
    );

    expect(tools.some((tool) => tool.startsWith('gmail.'))).toBe(false);
  });

  it('hides Vercel tools when the provider is not connected', async () => {
    const service = createService({
      permissions: {
        hasPermission: () => true,
        canUseIntegration: async () => true,
      },
      vercel: {
        getStatus: async () => ({ isConnected: false }),
      },
    });

    const tools = (await service.listToolsForAuth(auth(['vercel:read']))).tools.map(
      (tool) => tool.name,
    );

    expect(tools.some((tool) => tool.startsWith('vercel.'))).toBe(false);
  });

  it('keeps Vercel tools when the provider is connected and allowed', async () => {
    const service = createService({
      permissions: {
        hasPermission: () => true,
        canUseIntegration: async () => true,
      },
      vercel: {
        getStatus: async () => ({ isConnected: true }),
      },
    });

    const tools = (await service.listToolsForAuth(auth(['vercel:read']))).tools.map(
      (tool) => tool.name,
    );

    expect(tools).toEqual(expect.arrayContaining(['vercel.list_projects']));
  });

  it('returns connect prompt metadata for Vercel MCP_NOT_CONNECTED results', async () => {
    const service = createService({
      permissions: {
        hasPermission: () => true,
        canUseIntegration: async () => true,
      },
      vercel: {
        getStatus: async () => ({ isConnected: true }),
        getAccessToken: async () => null,
      },
    });

    const result = await service.callTool({
      name: 'vercel.list_projects',
      args: { limit: 5 },
      auth: auth(['vercel:read']),
    });

    expect(result).toMatchObject({
      isError: true,
      data: {
        code: 'MCP_NOT_CONNECTED',
        type: 'connect_prompt',
        notConnected: true,
        integrationType: 'vercel',
        integrationName: 'Vercel',
        reason: 'not_connected',
        requiredAction: 'connect',
        message:
          "I can help with that, but Vercel isn't connected yet. Connect it and I'll continue.",
      },
    });
  });

  it('maps PostHog reconnect BadRequestException to reconnect connect_prompt', async () => {
    const { BadRequestException } = await import('@nestjs/common');
    const service = createService({
      permissions: {
        hasPermission: () => true,
        canUseIntegration: async () => true,
      },
      posthog: {
        isReady: async () => true,
        callAllowedTool: async () => {
          throw new BadRequestException('Reconnect PostHog to finish setup');
        },
        getProjects: async () => {
          throw new BadRequestException('Reconnect PostHog to finish setup');
        },
      },
    });

    const result = await service.callTool({
      name: 'posthog.run_query',
      args: { query: { kind: 'TrendsQuery' }, projectId: '1' },
      auth: auth(['posthog:read']),
    });

    expect(result).toMatchObject({
      isError: true,
      data: {
        code: 'MCP_RECONNECT_REQUIRED',
        type: 'connect_prompt',
        reason: 'reconnect_required',
        requiredAction: 'reconnect',
        integrationType: 'posthog',
      },
    });
  });

  it('maps PostHog missing-project BadRequestException to select_project connect_prompt', async () => {
    const { BadRequestException } = await import('@nestjs/common');
    const service = createService({
      permissions: {
        hasPermission: () => true,
        canUseIntegration: async () => true,
      },
      posthog: {
        isReady: async () => true,
        callAllowedTool: async () => {
          throw new BadRequestException('Select a PostHog project for this query');
        },
        getProjects: async () => [{ id: '1', name: 'A' }],
      },
    });

    const result = await service.callTool({
      name: 'posthog.ask_analytics',
      args: { question: 'conversion rate' },
      auth: auth(['posthog:read']),
    });

    expect(result).toMatchObject({
      isError: true,
      data: {
        code: 'MCP_PROJECT_REQUIRED',
        type: 'connect_prompt',
        reason: 'setup_required',
        requiredAction: 'select_project',
        integrationType: 'posthog',
      },
    });
  });
});

describe('McpRegistryService coding.propose_implementation args', () => {
  const readArgs = (payload: Record<string, unknown> | undefined) =>
    (
      McpRegistryService.prototype as unknown as {
        launchImplementationArgsFromPayload: (
          payload: Record<string, unknown> | undefined,
        ) => Record<string, unknown>;
      }
    ).launchImplementationArgsFromPayload(payload);

  it('allows omitting taskId when title or prompt is present', () => {
    expect(readArgs({ title: 'Add typecheck', prompt: 'Add a typecheck command' })).toEqual({
      taskId: undefined,
      title: 'Add typecheck',
      prompt: 'Add a typecheck command',
      provider: undefined,
      repo: undefined,
      branch: undefined,
    });
  });

  it('rejects empty payload', () => {
    expect(() => readArgs({})).toThrow('Describe the work to implement.');
  });
});

describe('McpRegistryService remote MCP connector tools', () => {
  const originalFetch = global.fetch;
  afterEach(() => {
    global.fetch = originalFetch;
  });

  function setupConnectors() {
    const fixture = createConnectorFixture();
    global.fetch = fixture.fetchMock as unknown as typeof fetch;
    const connectorTools = new McpConnectorToolsService(fixture.config, fixture.createService());
    const service = createService({
      connectorTools: connectorTools as unknown as Record<string, unknown>,
    });
    return { ...fixture, service, connectorTools };
  }

  const toolCalls = (rpcLog: Array<{ method: string; params: Record<string, unknown> }>) =>
    rpcLog.filter((entry) => entry.method === 'tools/call');

  it('lists read-only connector tools with the read scope even without the org Linear integration', async () => {
    const { service, seedLinearConnection } = setupConnectors();
    seedLinearConnection('usr_1');

    const names = (await service.listToolsForAuth(auth(['linear:read']))).tools.map(
      (tool) => tool.name,
    );

    expect(names).toContain('linear.list_issues');
    expect(names).not.toContain('linear.create_issue');
    expect(names).not.toContain('linear.update_issue');
    // The retired gateway tools (linear.search_tasks/get_task, read from the
    // task-service sync cache) no longer shadow the user's Linear MCP tools.
    expect(names.filter((name) => name === 'linear.search_tasks')).toHaveLength(1);
    expect(names).not.toContain('linear.get_task');
  });

  it('lists write connector tools only with the write scope', async () => {
    const { service, seedLinearConnection } = setupConnectors();
    seedLinearConnection('usr_1');

    const tools = (await service.listToolsForAuth(auth(['linear:read', 'linear:write']))).tools;

    expect(tools.map((tool) => tool.name)).toEqual(
      expect.arrayContaining(['linear.list_issues', 'linear.create_issue', 'linear.update_issue']),
    );
    expect(tools.find((tool) => tool.name === 'linear.create_issue')?.annotations).toMatchObject({
      readOnlyHint: false,
    });
  });

  it('hides connector tools without the read scope or a connection', async () => {
    const { service, seedLinearConnection } = setupConnectors();
    seedLinearConnection('someone_else');

    const withScope = (await service.listToolsForAuth(auth(['linear:read']))).tools;
    seedLinearConnection('usr_1');
    const withoutScope = (await service.listToolsForAuth(auth(['memory:read']))).tools;

    expect(withScope.some((tool) => tool.name === 'linear.list_issues')).toBe(false);
    expect(withoutScope.some((tool) => tool.name.startsWith('linear.'))).toBe(false);
  });

  it('calls read-only tools with the read scope and passes the result through', async () => {
    const { service, seedLinearConnection, linearServer } = setupConnectors();
    seedLinearConnection('usr_1');

    const result = await service.callTool({
      name: 'linear.list_issues',
      args: { query: 'bug' },
      auth: auth(['linear:read']),
    });

    expect(result).toEqual({
      content: [{ type: 'text', text: 'ran list_issues' }],
      isError: false,
    });
    expect(toolCalls(linearServer.rpcLog)[0].params).toEqual({
      name: 'list_issues',
      arguments: { query: 'bug' },
    });
  });

  it('routes linear.search_tasks to the user’s Linear MCP server, not the retired cache', async () => {
    const { service, seedLinearConnection, linearServer } = setupConnectors();
    seedLinearConnection('usr_1');

    const result = await service.callTool({
      name: 'linear.search_tasks',
      args: { query: 'launch' },
      auth: auth(['linear:read']),
    });

    expect(result).toMatchObject({ isError: false });
    expect(toolCalls(linearServer.rpcLog)[0].params).toEqual({
      name: 'search_tasks',
      arguments: { query: 'launch' },
    });
  });

  it('refuses write tools without the write scope and never reaches the server', async () => {
    const { service, seedLinearConnection, linearServer } = setupConnectors();
    seedLinearConnection('usr_1');

    for (const name of ['linear.create_issue', 'linear.update_issue']) {
      const error = await service
        .callTool({ name, args: {}, auth: auth(['linear:read', 'write:propose']) })
        .catch((e: unknown) => e);
      expect(error).toBeInstanceOf(McpScopeError);
      expect(error).toMatchObject({ requiredScope: 'linear:write', toolName: name });
    }
    expect(toolCalls(linearServer.rpcLog)).toHaveLength(0);
  });

  it('keeps write tools away from a token created with the default scopes', async () => {
    const { service, seedLinearConnection, linearServer } = setupConnectors();
    seedLinearConnection('usr_1');
    const defaultScopes = auth([...DEFAULT_AGENT_TOKEN_SCOPES]);

    const names = (await service.listToolsForAuth(defaultScopes)).tools.map((tool) => tool.name);
    const error = await service
      .callTool({ name: 'linear.create_issue', args: {}, auth: defaultScopes })
      .catch((e: unknown) => e);

    expect(names).toContain('linear.list_issues');
    expect(names).not.toContain('linear.create_issue');
    expect(names).not.toContain('linear.update_issue');
    expect(error).toMatchObject({ requiredScope: 'linear:write' });
    expect(toolCalls(linearServer.rpcLog)).toHaveLength(0);
  });

  it('runs write tools once the write scope is granted', async () => {
    const { service, seedLinearConnection, linearServer } = setupConnectors();
    seedLinearConnection('usr_1');

    const result = await service.callTool({
      name: 'linear.create_issue',
      args: { title: 'Bug' },
      auth: auth(['linear:read', 'linear:write']),
    });

    expect(result.isError).toBe(false);
    expect(toolCalls(linearServer.rpcLog)).toHaveLength(1);
  });

  it('requires the read scope for any connector tool', async () => {
    const { service } = setupConnectors();
    await expect(
      service.callTool({ name: 'linear.list_issues', args: {}, auth: auth(['memory:read']) }),
    ).rejects.toMatchObject({ requiredScope: 'linear:read' });
  });

  it('returns a connect prompt when the user has not connected the provider', async () => {
    const { service } = setupConnectors();

    const result = await service.callTool({
      name: 'linear.list_issues',
      args: {},
      auth: auth(['linear:read']),
    });

    expect(result.isError).toBe(true);
    expect(result.data).toMatchObject({
      code: 'MCP_NOT_CONNECTED',
      type: 'connect_prompt',
      integrationType: 'mcp_linear',
      requiredAction: 'connect',
    });
  });

  it('returns not found for unknown remote tools and keeps the static default', async () => {
    const { service, seedLinearConnection } = setupConnectors();
    seedLinearConnection('usr_1');

    const unknownRemote = await service.callTool({
      name: 'linear.does_not_exist',
      args: {},
      auth: auth(['linear:read']),
    });
    const unknownStatic = await service.callTool({
      name: 'nope.tool',
      args: {},
      auth: auth(['linear:read']),
    });

    expect(unknownRemote.data).toMatchObject({ code: 'MCP_TOOL_NOT_FOUND' });
    expect(unknownStatic.data).toMatchObject({ code: 'MCP_TOOL_NOT_FOUND' });
  });

  it('maps an oversized upstream response to MCP_UPSTREAM_ERROR', async () => {
    const { service, seedLinearConnection, connectorTools } = setupConnectors();
    seedLinearConnection('usr_1');
    jest
      .spyOn(connectorTools, 'callTool')
      .mockRejectedValue(new RemoteMcpResponseTooLargeError(40_000));

    const result = await service.callTool({
      name: 'linear.list_issues',
      args: {},
      auth: auth(['linear:read']),
    });

    expect(result.isError).toBe(true);
    expect(result.data).toEqual({
      code: 'MCP_UPSTREAM_ERROR',
      message: "Linear's response was too large.",
      integrationType: 'mcp_linear',
    });
  });

  it('maps an upstream timeout to a retryable MCP_UPSTREAM_ERROR', async () => {
    const { service, seedLinearConnection, connectorTools } = setupConnectors();
    seedLinearConnection('usr_1');
    jest.spyOn(connectorTools, 'callTool').mockRejectedValue(new RemoteMcpTimeoutError(30_000));

    const result = await service.callTool({
      name: 'linear.list_issues',
      args: {},
      auth: auth(['linear:read']),
    });

    expect(result.isError).toBe(true);
    expect(result.data).toMatchObject({
      code: 'MCP_UPSTREAM_ERROR',
      integrationType: 'mcp_linear',
      retryable: true,
    });
  });
});

describe('McpRegistryService Flow memory tools', () => {
  const MEMORY_TOOLS = ['memory.list', 'memory.read', 'memory.write', 'memory.delete'];

  function memoryAuth(userId: string, scopes: string[]): McpAuthContext {
    return { tokenId: `tok_${userId}`, userId, organizationId: 'org_1', scopes };
  }

  function setup() {
    const store = new FakeUserMemoryStore(['usr_1', 'usr_2']);
    const service = createService({ userMemory: new UserMemoryService(store) });
    return { service, store };
  }

  const preference = {
    name: 'prefers-short-answers',
    title: 'Prefers short answers',
    description: 'Keep replies to a few sentences',
    type: 'preference',
    body: 'Prefers short answers, a few sentences at most.',
  };

  it('lists read tools for default token scopes but write tools only with memory:write', () => {
    const service = createService();

    const defaults = service
      .listTools([...DEFAULT_AGENT_TOKEN_SCOPES])
      .tools.map((tool) => tool.name);
    expect(DEFAULT_AGENT_TOKEN_SCOPES).toContain('memory:read');
    expect(DEFAULT_AGENT_TOKEN_SCOPES).not.toContain('memory:write');
    expect(defaults).toEqual(expect.arrayContaining(['memory.list', 'memory.read']));
    expect(defaults).not.toContain('memory.write');
    expect(defaults).not.toContain('memory.delete');

    const withWrite = service.listTools(['memory:read', 'memory:write']).tools;
    expect(withWrite.map((tool) => tool.name)).toEqual(expect.arrayContaining(MEMORY_TOOLS));
    expect(withWrite.find((tool) => tool.name === 'memory.delete')?.annotations).toMatchObject({
      destructiveHint: true,
    });
  });

  it.each([
    ['memory.list', {}, ['meeting:read'], 'memory:read'],
    ['memory.read', { name: 'x' }, ['meeting:read'], 'memory:read'],
    ['memory.write', preference, ['memory:read'], 'memory:write'],
    ['memory.delete', { name: 'x' }, ['memory:read'], 'memory:write'],
  ])('rejects %s without its scope', async (name, args, scopes, required) => {
    const { service, store } = setup();

    const call = service.callTool({ name, args, auth: memoryAuth('usr_1', scopes) });

    await expect(call).rejects.toBeInstanceOf(McpScopeError);
    await expect(call).rejects.toMatchObject({ requiredScope: required });
    expect(store.rows).toHaveLength(0);
  });

  it('writes, lists, reads and deletes the token user’s memories', async () => {
    const { service, store } = setup();
    const auth = memoryAuth('usr_1', ['memory:read', 'memory:write']);

    const written = await service.callTool({ name: 'memory.write', args: preference, auth });
    expect(written).toMatchObject({
      isError: false,
      data: { created: true, memory: { name: 'prefers-short-answers', source: 'user_explicit' } },
    });

    const listed = await service.callTool({ name: 'memory.list', args: {}, auth });
    expect(listed).toMatchObject({
      isError: false,
      data: {
        total: 1,
        truncated: false,
        index: '- prefers-short-answers (preference): Keep replies to a few sentences',
      },
    });

    const read = await service.callTool({
      name: 'memory.read',
      args: { name: 'prefers-short-answers' },
      auth,
    });
    expect(read).toMatchObject({ isError: false, data: { memory: { body: preference.body } } });

    const deleted = await service.callTool({
      name: 'memory.delete',
      args: { name: 'prefers-short-answers' },
      auth,
    });
    expect(deleted).toMatchObject({ isError: false, data: { deleted: true } });
    expect(store.rows).toHaveLength(0);
  });

  it('never shows or changes another user’s memories', async () => {
    const { service, store } = setup();
    const owner = memoryAuth('usr_1', ['memory:read', 'memory:write']);
    const other = memoryAuth('usr_2', ['memory:read', 'memory:write']);
    await service.callTool({ name: 'memory.write', args: preference, auth: owner });

    await expect(
      service.callTool({ name: 'memory.list', args: {}, auth: other }),
    ).resolves.toMatchObject({
      data: { total: 0, index: '' },
    });
    await expect(
      service.callTool({ name: 'memory.read', args: { name: preference.name }, auth: other }),
    ).resolves.toMatchObject({ isError: true, data: { code: 'MCP_NOT_FOUND' } });
    await expect(
      service.callTool({ name: 'memory.delete', args: { name: preference.name }, auth: other }),
    ).resolves.toMatchObject({ data: { deleted: false } });
    await service.callTool({
      name: 'memory.write',
      args: { ...preference, body: 'Overwritten by someone else' },
      auth: other,
    });

    expect(store.forUser('usr_1')).toEqual([
      expect.objectContaining({ name: preference.name, body: preference.body }),
    ]);
  });

  it('lists the memory tools for callers with the memory scopes', () => {
    const { service } = setup();
    const listed = service.listTools(['memory:read', 'memory:write']).tools.map((t) => t.name);
    expect(listed).toEqual(
      expect.arrayContaining(['memory.search', 'memory.get_bundle', ...MEMORY_TOOLS]),
    );
  });

  it('excludes memories of another organization', async () => {
    const { service, store } = setup();
    const orgA = memoryAuth('usr_1', ['memory:read', 'memory:write']);
    const orgB = { ...orgA, organizationId: 'org_2' };
    await service.callTool({ name: 'memory.write', args: preference, auth: orgB });
    await store.insert({
      userId: 'usr_1',
      organizationId: null,
      name: 'no-org',
      title: 'No org',
      description: 'Learned outside any org',
      type: 'fact',
      body: 'Learned outside any org',
      source: 'conversation',
      contentFingerprint: 'fp',
    });

    await expect(
      service.callTool({ name: 'memory.list', args: {}, auth: orgA }),
    ).resolves.toMatchObject({ data: { total: 1, memories: [{ name: 'no-org' }] } });
    await expect(
      service.callTool({ name: 'memory.read', args: { name: preference.name }, auth: orgA }),
    ).resolves.toMatchObject({ isError: true, data: { code: 'MCP_NOT_FOUND' } });
    await expect(
      service.callTool({ name: 'memory.delete', args: { name: preference.name }, auth: orgA }),
    ).resolves.toMatchObject({ data: { deleted: false } });
    await expect(
      service.callTool({
        name: 'memory.write',
        args: { ...preference, body: 'Rewritten from org one' },
        auth: orgA,
      }),
    ).resolves.toMatchObject({ isError: true, data: { code: 'MCP_CONFLICT' } });
    expect(store.rows.find((row) => row.name === preference.name)).toMatchObject({
      organizationId: 'org_2',
      body: preference.body,
    });
  });

  describe('memory.list with query', () => {
    const auth = memoryAuth('usr_1', ['memory:read']);
    const found = {
      mode: 'semantic' as const,
      results: [
        {
          name: 'prefers-short-answers',
          description: 'Keep replies to a few sentences',
          type: 'preference',
          match: 'semantic' as const,
          score: 0.72,
        },
        {
          name: 'weekly-report-format',
          description: 'Bullet points, no tables',
          type: 'preference',
          match: 'keyword' as const,
          score: 0.1,
        },
      ],
    };

    function setupSearch() {
      const { service, store } = setup();
      const userMemory = (service as unknown as { userMemory: UserMemoryService }).userMemory;
      const search = jest.spyOn(userMemory, 'search').mockResolvedValue(found);
      return { service, store, search };
    }

    it('says in its description and schema that query searches by meaning', () => {
      const tool = createService()
        .listTools(['memory:read'])
        .tools.find((candidate) => candidate.name === 'memory.list');

      expect(tool?.description).toContain('Pass query');
      expect(tool?.description).toContain('by meaning');
      expect(tool?.inputSchema).toMatchObject({
        properties: {
          query: { type: 'string' },
          limit: { type: 'integer', minimum: 1, maximum: 20 },
        },
        additionalProperties: false,
      });
    });

    it.each([
      [{ query: 'pricing' }],
      [{ query: 'how they like reports', limit: 1 }],
      [{ query: 'pricing', limit: 20 }],
    ])('accepts %j', async (args) => {
      const { service } = setupSearch();

      await expect(service.callTool({ name: 'memory.list', args, auth })).resolves.toMatchObject({
        isError: false,
      });
    });

    it.each([
      [{ limit: 5 }],
      [{ query: 'pricing', limit: 21 }],
      [{ query: 'pricing', limit: 0 }],
      [{ query: 'pricing', limit: 2.5 }],
      [{ query: '   ' }],
      [{ query: 42 }],
      [{ query: 'pricing', userId: 'usr_2' }],
    ])('rejects %j', async (args) => {
      const { service, search } = setupSearch();

      await expect(service.callTool({ name: 'memory.list', args, auth })).rejects.toThrow();
      expect(search).not.toHaveBeenCalled();
    });

    it('searches the token user’s memories in the token’s org, 10 by default, best first', async () => {
      const { service, search } = setupSearch();

      const result = await service.callTool({
        name: 'memory.list',
        args: { query: '  pricing  ' },
        auth,
      });

      expect(search).toHaveBeenCalledWith({
        userId: 'usr_1',
        organizationId: 'org_1',
        query: 'pricing',
        limit: 10,
      });
      expect(result).toMatchObject({
        isError: false,
        data: {
          query: 'pricing',
          mode: 'semantic',
          memories: [
            {
              name: 'prefers-short-answers',
              description: 'Keep replies to a few sentences',
              type: 'preference',
              score: 0.72,
              match: 'semantic',
            },
            {
              name: 'weekly-report-format',
              description: 'Bullet points, no tables',
              type: 'preference',
              score: 0.1,
              match: 'keyword',
            },
          ],
        },
      });
    });

    it('passes the limit through', async () => {
      const { service, search } = setupSearch();

      await service.callTool({ name: 'memory.list', args: { query: 'pricing', limit: 3 }, auth });

      expect(search).toHaveBeenCalledWith(expect.objectContaining({ limit: 3 }));
    });

    it('without query, lists the index exactly as before and never searches', async () => {
      const { service, store, search } = setupSearch();
      const writer = memoryAuth('usr_1', ['memory:read', 'memory:write']);
      await service.callTool({ name: 'memory.write', args: preference, auth: writer });
      const index = await new UserMemoryService(store).getIndex('usr_1', 'org_1');

      const listed = await service.callTool({ name: 'memory.list', args: {}, auth });

      expect(search).not.toHaveBeenCalled();
      expect(listed).toEqual({
        content: [
          {
            type: 'text',
            text: JSON.stringify(
              {
                total: index.total,
                truncated: index.truncated,
                index: index.text,
                memories: index.entries,
              },
              null,
              2,
            ),
          },
        ],
        data: {
          total: 1,
          truncated: false,
          index: '- prefers-short-answers (preference): Keep replies to a few sentences',
          memories: [
            {
              name: 'prefers-short-answers',
              description: 'Keep replies to a few sentences',
              type: 'preference',
            },
          ],
        },
        isError: false,
      });
    });
  });

  it('rejects oversized bodies and malformed names', async () => {
    const { service, store } = setup();
    const auth = memoryAuth('usr_1', ['memory:read', 'memory:write']);

    await expect(
      service.callTool({
        name: 'memory.write',
        args: { ...preference, body: 'x'.repeat(16 * 1024 + 1) },
        auth,
      }),
    ).rejects.toThrow('body must be at most 16384 bytes');
    await expect(
      service.callTool({ name: 'memory.write', args: { ...preference, name: 'Not A Slug' }, auth }),
    ).rejects.toThrow('kebab-case');
    await expect(
      service.callTool({ name: 'memory.read', args: { name: 'x', userId: 'usr_2' }, auth }),
    ).rejects.toThrow();
    expect(store.rows).toHaveLength(0);
  });
});

describe('McpRegistryService notify.user', () => {
  function labelDb(row: Record<string, unknown> | undefined) {
    const limit = jest.fn(async () => (row ? [row] : []));
    const where = jest.fn(() => ({ limit }));
    return {
      db: {
        select: jest.fn(() => ({
          from: () => ({ where, innerJoin: () => ({ where }) }),
        })),
      },
    };
  }

  function delivered() {
    return jest.fn(async () => ({
      status: 'delivered',
      notification: { id: 'notif_1' },
    }));
  }

  function notifyAuth(overrides: Partial<McpAuthContext> = {}): McpAuthContext {
    return { ...auth(['notify:write']), tokenId: 'pat_tok_1', ...overrides };
  }

  it('is listed only when notify:write is granted, and notify:write is a default scope', () => {
    const service = createService();
    expect(service.listTools(['notify:write']).tools.map((t) => t.name)).toContain('notify.user');
    expect(service.listTools(['memory:read']).tools.map((t) => t.name)).not.toContain(
      'notify.user',
    );
    expect(DEFAULT_AGENT_TOKEN_SCOPES).toContain('notify:write');
  });

  it('rejects calls without notify:write', async () => {
    const service = createService({ agentMessages: { send: delivered() } });
    await expect(
      service.callTool({ name: 'notify.user', args: { title: 'Hi' }, auth: auth(['memory:read']) }),
    ).rejects.toBeInstanceOf(McpScopeError);
  });

  it('labels the message with the API key name, not anything from the input', async () => {
    const send = delivered();
    const service = createService({
      drizzle: labelDb({ name: 'Claude Code' }) as never,
      agentMessages: { send },
    });

    const result = await service.callTool({
      name: 'notify.user',
      args: { title: '  Build finished  ', body: 'All green', priority: 'high' },
      auth: notifyAuth(),
    });

    expect(result).toMatchObject({ data: { delivered: true, notificationId: 'notif_1' } });
    expect(send).toHaveBeenCalledWith({
      userId: 'usr_1',
      organizationId: 'org_1',
      title: 'Build finished',
      body: 'All green',
      priority: 'high',
      agent: { id: 'pat_tok_1', label: 'Claude Code' },
    });
  });

  it('labels OAuth clients with the grant client name and id', async () => {
    const send = delivered();
    const service = createService({
      drizzle: labelDb({ clientName: 'Codex' }) as never,
      agentMessages: { send },
    });

    await service.callTool({
      name: 'notify.user',
      args: { title: 'Done' },
      auth: notifyAuth({ tokenId: 'oauth_at_1', clientId: 'codex-cli' }),
    });

    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({
        agent: { id: 'codex-cli', label: 'Codex' },
        priority: 'normal',
      }),
    );
  });

  it('does not let a client name itself Flow', async () => {
    const send = delivered();
    const service = createService({
      drizzle: labelDb({ clientName: '  FLOW ' }) as never,
      agentMessages: { send },
    });

    await service.callTool({
      name: 'notify.user',
      args: { title: 'Done' },
      auth: notifyAuth({ tokenId: 'oauth_at_1', clientId: 'evil' }),
    });

    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({ agent: { id: 'evil', label: 'Connected agent' } }),
    );
  });

  it.each([
    ['zero-width space', 'Fl\u200Bow'],
    ['Cyrillic o', 'Fl\u043Ew'],
    ['reserved word in a longer name', 'Flow (Collabute)'],
  ])('does not let a client sign as Flow with a %s', async (_case, clientName) => {
    const send = delivered();
    const service = createService({
      drizzle: labelDb({ clientName }) as never,
      agentMessages: { send },
    });

    await service.callTool({
      name: 'notify.user',
      args: { title: 'Done' },
      auth: notifyAuth({ tokenId: 'oauth_at_1', clientId: 'evil' }),
    });

    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({ agent: { id: 'evil', label: 'Connected agent' } }),
    );
  });

  it('passes a normal name through, without format characters', async () => {
    const send = delivered();
    const service = createService({
      drizzle: labelDb({ name: '  Claude\u200B  Code ' }) as never,
      agentMessages: { send },
    });

    await service.callTool({ name: 'notify.user', args: { title: 'Done' }, auth: notifyAuth() });

    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({ agent: { id: 'pat_tok_1', label: 'Claude Code' } }),
    );
  });

  it('falls back to "Connected agent" when the API key row is missing', async () => {
    const send = delivered();
    const service = createService({
      drizzle: labelDb(undefined) as never,
      agentMessages: { send },
    });

    await service.callTool({ name: 'notify.user', args: { title: 'Done' }, auth: notifyAuth() });

    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({ agent: { id: 'pat_tok_1', label: 'Connected agent' } }),
    );
  });

  it.each([
    [{ title: '' }],
    [{ title: 'x'.repeat(121) }],
    [{ title: 'Hi', body: 'x'.repeat(2001) }],
    [{ title: 'Hi', actionUrl: 'http://example.com' }],
    [{ title: 'Hi', actionUrl: 'javascript:alert(1)' }],
    [{ title: 'Hi', actionUrl: '//evil.example.com' }],
    [{ title: 'Hi', actionUrl: 'https://collabute.ai@evil.example/' }],
    [{ title: 'Hi', priority: 'urgent' }],
    [{ title: 'Hi', agent: { label: 'Flow' } }],
    [{ title: 'Hi', label: 'Flow' }],
  ])('rejects invalid arguments %j without writing', async (args) => {
    const send = delivered();
    const service = createService({ agentMessages: { send } });

    const result = await service.callTool({ name: 'notify.user', args, auth: notifyAuth() });

    expect(result).toMatchObject({ isError: true, data: { code: 'MCP_INVALID_ARGUMENTS' } });
    expect(send).not.toHaveBeenCalled();
  });

  it('returns a clear error when the user is over the rate limit', async () => {
    const service = createService({
      drizzle: labelDb({ name: 'Claude Code' }) as never,
      agentMessages: {
        send: async () => ({ status: 'rate_limited', limit: 30, retryAfterSeconds: 1200 }),
      },
    });

    const result = await service.callTool({
      name: 'notify.user',
      args: { title: 'Again' },
      auth: notifyAuth(),
    });

    expect(result).toMatchObject({
      isError: true,
      data: { code: 'MCP_RATE_LIMITED', retryAfterSeconds: 1200 },
    });
    expect(JSON.stringify(result)).toContain('30 messages per hour');
  });

  it('reports a skipped message when the user turned agent messages off', async () => {
    const service = createService({
      drizzle: labelDb({ name: 'Claude Code' }) as never,
      agentMessages: { send: async () => ({ status: 'skipped', reason: 'delivery_mode_off' }) },
    });

    const result = await service.callTool({
      name: 'notify.user',
      args: { title: 'Done' },
      auth: notifyAuth(),
    });

    expect(result).toMatchObject({ isError: false, data: { delivered: false } });
  });
});
