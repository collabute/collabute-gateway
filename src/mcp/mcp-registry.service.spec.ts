import { McpRegistryService, McpScopeError } from './mcp-registry.service';
import type { McpAuthContext } from './mcp.types';

function createService(overrides?: {
  drizzle?: { db: { select: (...args: unknown[]) => unknown } };
  permissions?: { hasPermission: (...args: unknown[]) => boolean };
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
    } as const);

  return new McpRegistryService(
    {} as never,
    {} as never,
    drizzle as never,
    permissions as never,
    {} as never,
    {} as never,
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
