import { ForbiddenException, Injectable } from '@nestjs/common';
import { and, desc, eq, ilike, inArray, or } from 'drizzle-orm';
import { z } from 'zod';
import { MemoryInjectorService } from '@/context-graph/services/memory-injector.service';
import { DrizzleService } from '@/database/drizzle.service';
import {
  externalTasks,
  members,
  slackMessageBuffer,
  slackMessageThreads,
  slackSuggestions,
  slackWorkspaces,
} from '@/database/schema';
import type { RequestUser } from '@/session/types';
import { PermissionsService } from '@/permissions/permissions.service';
import { RetrievalService } from '@/modules/retrieval/retrieval.service';
import { VercelOAuthService } from '@/vercel/vercel-oauth.service';
import { AgentProposalsService } from '@/agent-proposals/agent-proposals.service';
import type { AgentTokenScope } from '@/agent-tokens/agent-tokens.service';
import type {
  McpAuthContext,
  McpPromptDefinition,
  McpResourceDefinition,
  McpToolDefinition,
} from './mcp.types';

const memorySearchArgsSchema = z.object({
  query: z.string().trim().min(1),
  contextScope: z.enum(['home', 'meeting']).default('home'),
  meetingId: z.string().trim().min(1).optional(),
  topK: z.number().int().min(1).max(50).optional(),
});

const memoryBundleArgsSchema = z.object({
  query: z.string().trim().min(1).optional(),
  intentType: z
    .enum([
      'chat',
      'qa',
      'summary',
      'title',
      'topic_extraction',
      'decision_extraction',
      'suggestion_ai',
      'suggestion_generation',
      'triage',
      'message_evaluation',
      'calendar_reminder',
      'cross_domain_general',
    ])
    .default('cross_domain_general'),
  meetingId: z.string().trim().min(1).optional(),
  tokenBudget: z.number().int().min(200).max(12000).default(2000),
});

const linearSearchArgsSchema = z.object({
  query: z.string().trim().min(1).optional(),
  status: z.string().trim().min(1).optional(),
  assigneeUserId: z.string().trim().min(1).optional(),
  limit: z.number().int().min(1).max(100).default(20),
});

const linearGetTaskArgsSchema = z.object({
  externalTaskId: z.string().trim().min(1),
});

const slackSearchThreadsArgsSchema = z.object({
  query: z.string().trim().min(1),
  channelId: z.string().trim().min(1).optional(),
  limit: z.number().int().min(1).max(100).default(20),
});

const slackListSuggestionsArgsSchema = z.object({
  status: z.string().trim().min(1).optional(),
  limit: z.number().int().min(1).max(100).default(20),
});

const vercelListProjectsArgsSchema = z.object({
  limit: z.number().int().min(1).max(100).default(20),
});

const vercelListDeploymentsArgsSchema = z.object({
  projectId: z.string().trim().min(1).optional(),
  state: z.string().trim().min(1).optional(),
  limit: z.number().int().min(1).max(100).default(20),
});

const vercelGetDeploymentArgsSchema = z.object({
  deploymentId: z.string().trim().min(1),
});

const memoryProposeWriteArgsSchema = z.object({
  type: z.string().trim().min(1),
  content: z.string().trim().min(1),
  sourceRef: z.string().trim().min(1).optional(),
  confidence: z.number().min(0).max(1).optional(),
});

const integrationProposeActionArgsSchema = z.object({
  provider: z.enum(['linear', 'slack', 'vercel']),
  actionType: z.string().trim().min(1),
  payload: z.record(z.string(), z.unknown()).optional(),
});

const SENSITIVE_KEY_PATTERN = /(token|secret|password|authorization|cookie|api[_-]?key|refresh)/i;
const VERCEL_TIMEOUT_MS = 10_000;
const VERCEL_MAX_RETRIES = 2;

const TOOL_SCOPE_REQUIREMENTS: Partial<Record<string, AgentTokenScope>> = {
  'memory.search': 'memory:read',
  'memory.get_bundle': 'memory:read',
  'linear.search_tasks': 'linear:read',
  'linear.get_task': 'linear:read',
  'slack.search_threads': 'slack:read',
  'slack.list_suggestions': 'slack:read',
  'vercel.list_projects': 'vercel:read',
  'vercel.list_deployments': 'vercel:read',
  'vercel.get_deployment': 'vercel:read',
  'memory.propose_write': 'write:propose',
  'integration.propose_action': 'write:propose',
};

export class McpScopeError extends Error {
  constructor(
    public readonly requiredScope: AgentTokenScope,
    public readonly toolName: string,
  ) {
    super(`Tool ${toolName} requires scope ${requiredScope}`);
  }
}

@Injectable()
export class McpRegistryService {
  constructor(
    private readonly memoryInjector: MemoryInjectorService,
    private readonly retrievalService: RetrievalService,
    private readonly drizzle: DrizzleService,
    private readonly permissions: PermissionsService,
    private readonly vercelOAuth: VercelOAuthService,
    private readonly agentProposals: AgentProposalsService,
  ) {}

  listTools(availableScopes?: string[]): { tools: McpToolDefinition[] } {
    const tools: McpToolDefinition[] = [
        {
          name: 'system.ping',
          description: 'Health check for MCP connectivity and tenant resolution.',
          inputSchema: { type: 'object', properties: {}, additionalProperties: false },
        },
        {
          name: 'memory.search',
          description: 'Run memory-first retrieval against organizational context.',
          inputSchema: {
            type: 'object',
            properties: {
              query: { type: 'string' },
              contextScope: { type: 'string', enum: ['home', 'meeting'] },
              meetingId: { type: 'string' },
              topK: { type: 'number' },
            },
            required: ['query'],
            additionalProperties: false,
          },
        },
        {
          name: 'memory.get_bundle',
          description: 'Get intent-specific memory bundle for a task.',
          inputSchema: {
            type: 'object',
            properties: {
              query: { type: 'string' },
              intentType: { type: 'string' },
              meetingId: { type: 'string' },
              tokenBudget: { type: 'number' },
            },
            additionalProperties: false,
          },
        },
        {
          name: 'linear.search_tasks',
          description: 'Search normalized external Linear tasks cached in Collabute.',
          inputSchema: {
            type: 'object',
            properties: {
              query: { type: 'string' },
              status: { type: 'string' },
              assigneeUserId: { type: 'string' },
              limit: { type: 'number' },
            },
            additionalProperties: false,
          },
        },
        {
          name: 'linear.get_task',
          description: 'Get one normalized Linear task by external task id/key.',
          inputSchema: {
            type: 'object',
            properties: { externalTaskId: { type: 'string' } },
            required: ['externalTaskId'],
            additionalProperties: false,
          },
        },
        {
          name: 'slack.search_threads',
          description: 'Search Slack thread/message content in Collabute indexes.',
          inputSchema: {
            type: 'object',
            properties: {
              query: { type: 'string' },
              channelId: { type: 'string' },
              limit: { type: 'number' },
            },
            required: ['query'],
            additionalProperties: false,
          },
        },
        {
          name: 'slack.list_suggestions',
          description: 'List Slack suggestions generated by Collabute.',
          inputSchema: {
            type: 'object',
            properties: {
              status: { type: 'string' },
              limit: { type: 'number' },
            },
            additionalProperties: false,
          },
        },
        {
          name: 'vercel.list_projects',
          description: 'List projects from connected Vercel integration.',
          inputSchema: {
            type: 'object',
            properties: { limit: { type: 'number' } },
            additionalProperties: false,
          },
        },
        {
          name: 'vercel.list_deployments',
          description: 'List deployments from connected Vercel integration.',
          inputSchema: {
            type: 'object',
            properties: {
              projectId: { type: 'string' },
              state: { type: 'string' },
              limit: { type: 'number' },
            },
            additionalProperties: false,
          },
        },
        {
          name: 'vercel.get_deployment',
          description: 'Get one deployment by Vercel deployment id.',
          inputSchema: {
            type: 'object',
            properties: { deploymentId: { type: 'string' } },
            required: ['deploymentId'],
            additionalProperties: false,
          },
        },
        {
          name: 'memory.propose_write',
          description: 'Create a pending proposal to write memory data.',
          inputSchema: {
            type: 'object',
            properties: {
              type: { type: 'string' },
              content: { type: 'string' },
              sourceRef: { type: 'string' },
              confidence: { type: 'number' },
            },
            required: ['type', 'content'],
            additionalProperties: false,
          },
        },
        {
          name: 'integration.propose_action',
          description: 'Create a pending proposal for integration-side action.',
          inputSchema: {
            type: 'object',
            properties: {
              provider: { type: 'string', enum: ['linear', 'slack', 'vercel'] },
              actionType: { type: 'string' },
              payload: { type: 'object' },
            },
            required: ['provider', 'actionType'],
            additionalProperties: false,
          },
        },
      ];

    if (!availableScopes || availableScopes.length === 0) {
      return { tools };
    }

    const set = new Set(availableScopes);
    return {
      tools: tools.filter((tool) => {
        const requiredScope = TOOL_SCOPE_REQUIREMENTS[tool.name];
        return !requiredScope || set.has(requiredScope);
      }),
    };
  }

  async callTool(input: {
    name: string;
    args: Record<string, unknown>;
    auth: McpAuthContext;
  }): Promise<Record<string, unknown>> {
    this.assertScopeForTool(input.name, input.auth.scopes);

    switch (input.name) {
      case 'system.ping':
        return this.ok({
          ok: true,
          service: 'collabute-mcp',
          now: new Date().toISOString(),
          organizationId: input.auth.organizationId,
          userId: input.auth.userId,
        });
      case 'memory.search':
        return this.ok(await this.memorySearch(memorySearchArgsSchema.parse(input.args), input.auth));
      case 'memory.get_bundle':
        return this.ok(
          await this.memoryGetBundle(memoryBundleArgsSchema.parse(input.args), input.auth),
        );
      case 'linear.search_tasks':
        return this.ok(
          await this.linearSearchTasks(linearSearchArgsSchema.parse(input.args), input.auth),
        );
      case 'linear.get_task':
        return this.ok(await this.linearGetTask(linearGetTaskArgsSchema.parse(input.args), input.auth));
      case 'slack.search_threads':
        return this.ok(
          await this.slackSearchThreads(slackSearchThreadsArgsSchema.parse(input.args), input.auth),
        );
      case 'slack.list_suggestions':
        return this.ok(
          await this.slackListSuggestions(slackListSuggestionsArgsSchema.parse(input.args), input.auth),
        );
      case 'vercel.list_projects':
        return this.ok(
          await this.vercelListProjects(vercelListProjectsArgsSchema.parse(input.args), input.auth),
        );
      case 'vercel.list_deployments':
        return this.ok(
          await this.vercelListDeployments(
            vercelListDeploymentsArgsSchema.parse(input.args),
            input.auth,
          ),
        );
      case 'vercel.get_deployment':
        return this.ok(
          await this.vercelGetDeployment(vercelGetDeploymentArgsSchema.parse(input.args), input.auth),
        );
      case 'memory.propose_write':
        return this.ok(
          await this.memoryProposeWrite(memoryProposeWriteArgsSchema.parse(input.args), input.auth),
        );
      case 'integration.propose_action':
        return this.ok(
          await this.integrationProposeAction(
            integrationProposeActionArgsSchema.parse(input.args),
            input.auth,
          ),
        );
      default:
        return this.fail('MCP_TOOL_NOT_FOUND', `Tool ${input.name} not found.`);
    }
  }

  private assertScopeForTool(toolName: string, scopes: string[]): void {
    const requiredScope = TOOL_SCOPE_REQUIREMENTS[toolName];
    if (!requiredScope) return;

    if (!scopes.includes(requiredScope)) {
      throw new McpScopeError(requiredScope, toolName);
    }
  }

  listResources(): { resources: McpResourceDefinition[] } {
    return {
      resources: [
        {
          uri: 'collabute://capabilities',
          name: 'Collabute MCP Capabilities',
          description: 'High-level list of currently available MCP capabilities.',
          mimeType: 'application/json',
        },
      ],
    };
  }

  readResource(uri: string): Record<string, unknown> {
    if (uri === 'collabute://capabilities') {
      return {
        contents: [
          {
            uri,
            mimeType: 'application/json',
            text: JSON.stringify(
              {
                version: 'v0-phase3',
                tools: this.listTools().tools.map((t) => t.name),
                resources: ['collabute://capabilities'],
                prompts: ['collabute.default'],
              },
              null,
              2,
            ),
          },
        ],
      };
    }

    return this.fail('MCP_RESOURCE_NOT_FOUND', `Resource ${uri} not found.`);
  }

  listPrompts(): { prompts: McpPromptDefinition[] } {
    return {
      prompts: [
        {
          name: 'collabute.default',
          description:
            'Default guidance for when to use Collabute MCP in external AI assistants.',
          arguments: [
            {
              name: 'task',
              description: 'The current user task or question.',
              required: false,
            },
          ],
        },
      ],
    };
  }

  getPrompt(name: string, args?: Record<string, unknown>): Record<string, unknown> {
    if (name === 'collabute.default') {
      const task = typeof args?.task === 'string' ? args.task : '';
      return {
        description: 'Default Collabute MCP guidance',
        messages: [
          {
            role: 'system',
            content: {
              type: 'text',
              text:
                'Use Collabute MCP when requests are organization-specific, require recent org state, or need Slack/Linear/Vercel context. For generic requests, avoid unnecessary tool calls.',
            },
          },
          ...(task
            ? [
                {
                  role: 'user',
                  content: {
                    type: 'text',
                    text: `Current task: ${task}`,
                  },
                },
              ]
            : []),
        ],
      };
    }

    return {
      description: 'Prompt not found',
      isError: true,
      messages: [
        {
          role: 'assistant',
          content: {
            type: 'text',
            text: `Prompt ${name} not found.`,
          },
        },
      ],
    };
  }

  private async memorySearch(
    args: z.infer<typeof memorySearchArgsSchema>,
    auth: McpAuthContext,
  ): Promise<Record<string, unknown>> {
    const requestUser = await this.buildRequestUser(auth);
    const result = await this.retrievalService.search({
      requestId: `mcp_${Date.now()}`,
      user: requestUser,
      organizationId: auth.organizationId,
      request: {
        query: args.query,
        contextScope: args.contextScope,
        meetingId: args.meetingId,
        topK: args.topK,
        includeGraph: true,
      },
    });

    return result as unknown as Record<string, unknown>;
  }

  private async memoryGetBundle(
    args: z.infer<typeof memoryBundleArgsSchema>,
    auth: McpAuthContext,
  ): Promise<Record<string, unknown>> {
    const result = await this.memoryInjector.inject({
      userId: auth.userId,
      organizationId: auth.organizationId,
      intentType: args.intentType,
      query: args.query,
      meetingId: args.meetingId,
    });

    return {
      intentType: args.intentType,
      tokenBudget: args.tokenBudget,
      context: result.structuredContext,
      traces: result.traces,
      confidence: result.confidence,
      sources: result.sources,
      promptAddendum: this.trimByBudget(result.systemPromptAddendum, args.tokenBudget),
    };
  }

  private async linearSearchTasks(
    args: z.infer<typeof linearSearchArgsSchema>,
    auth: McpAuthContext,
  ): Promise<Record<string, unknown>> {
    await this.assertIntegrationUse(auth, 'linear');

    const conditions = [eq(externalTasks.organizationId, auth.organizationId), eq(externalTasks.providerType, 'LINEAR')];
    if (args.status) conditions.push(eq(externalTasks.status, args.status as typeof externalTasks.status._.data));
    if (args.assigneeUserId) conditions.push(eq(externalTasks.assigneeUserId, args.assigneeUserId));
    if (args.query) {
      conditions.push(or(ilike(externalTasks.title, `%${args.query}%`), ilike(externalTasks.description, `%${args.query}%`))!);
    }

    const rows = await this.drizzle.db
      .select()
      .from(externalTasks)
      .where(and(...conditions))
      .orderBy(desc(externalTasks.externalUpdatedAt), desc(externalTasks.updatedAt))
      .limit(args.limit);

    return {
      provider: 'linear',
      count: rows.length,
      items: rows.map((r) => ({
        id: r.id,
        externalId: r.externalId,
        externalKey: r.externalKey,
        externalUrl: r.externalUrl,
        title: r.title,
        description: r.description,
        status: r.status,
        priority: r.priority,
        assigneeUserId: r.assigneeUserId,
        assigneeName: r.assigneeName,
        dueDate: r.dueDate,
        externalUpdatedAt: r.externalUpdatedAt,
        metadata: r.providerMetadata,
      })),
    };
  }

  private async linearGetTask(
    args: z.infer<typeof linearGetTaskArgsSchema>,
    auth: McpAuthContext,
  ): Promise<Record<string, unknown>> {
    await this.assertIntegrationUse(auth, 'linear');

    const [row] = await this.drizzle.db
      .select()
      .from(externalTasks)
      .where(
        and(
          eq(externalTasks.organizationId, auth.organizationId),
          eq(externalTasks.providerType, 'LINEAR'),
          or(
            eq(externalTasks.externalId, args.externalTaskId),
            eq(externalTasks.externalKey, args.externalTaskId),
            eq(externalTasks.id, args.externalTaskId),
          )!,
        ),
      )
      .limit(1);

    if (!row) {
      return this.fail('MCP_NOT_FOUND', `Linear task ${args.externalTaskId} not found.`);
    }

    return {
      provider: 'linear',
      item: {
        id: row.id,
        externalId: row.externalId,
        externalKey: row.externalKey,
        externalUrl: row.externalUrl,
        title: row.title,
        description: row.description,
        status: row.status,
        priority: row.priority,
        assigneeUserId: row.assigneeUserId,
        assigneeName: row.assigneeName,
        dueDate: row.dueDate,
        externalUpdatedAt: row.externalUpdatedAt,
        metadata: row.providerMetadata,
      },
    };
  }

  private async slackSearchThreads(
    args: z.infer<typeof slackSearchThreadsArgsSchema>,
    auth: McpAuthContext,
  ): Promise<Record<string, unknown>> {
    await this.assertIntegrationUse(auth, 'slack');

    const workspaces = await this.drizzle.db
      .select({ id: slackWorkspaces.id })
      .from(slackWorkspaces)
      .where(eq(slackWorkspaces.organizationId, auth.organizationId));
    const workspaceIds = workspaces.map((w) => w.id);
    if (!workspaceIds.length) {
      return { provider: 'slack', count: 0, items: [] };
    }

    const messageConditions = [
      inArray(slackMessageBuffer.workspaceId, workspaceIds),
      ilike(slackMessageBuffer.text, `%${args.query}%`),
    ];
    if (args.channelId) {
      messageConditions.push(eq(slackMessageBuffer.channelId, args.channelId));
    }

    const messages = await this.drizzle.db
      .select()
      .from(slackMessageBuffer)
      .where(and(...messageConditions))
      .orderBy(desc(slackMessageBuffer.createdAt))
      .limit(args.limit);

    const threadIds = Array.from(
      new Set(messages.map((m) => `${m.workspaceId}:${m.channelId}:${m.threadTs ?? m.messageTs}`)),
    );

    return {
      provider: 'slack',
      count: messages.length,
      items: messages.map((m) => ({
        id: `${m.workspaceId}:${m.channelId}:${m.messageTs}`,
        workspaceId: m.workspaceId,
        channelId: m.channelId,
        threadTs: m.threadTs ?? m.messageTs,
        messageTs: m.messageTs,
        text: m.text,
        slackUserId: m.slackUserId,
        createdAt: m.createdAt,
      })),
      matchedThreads: threadIds,
    };
  }

  private async slackListSuggestions(
    args: z.infer<typeof slackListSuggestionsArgsSchema>,
    auth: McpAuthContext,
  ): Promise<Record<string, unknown>> {
    await this.assertIntegrationUse(auth, 'slack');

    const whereClause = args.status
      ? and(
          eq(slackSuggestions.organizationId, auth.organizationId),
          eq(slackSuggestions.status, args.status),
        )
      : eq(slackSuggestions.organizationId, auth.organizationId);

    const rows = await this.drizzle.db
      .select()
      .from(slackSuggestions)
      .where(whereClause)
      .orderBy(desc(slackSuggestions.createdAt))
      .limit(args.limit);

    return {
      provider: 'slack',
      count: rows.length,
      items: rows.map((r) => ({
        id: r.id,
        suggestionType: r.suggestionType,
        status: r.status,
        message: r.message,
        relevanceScore: r.relevanceScore,
        contextType: r.contextType,
        contextId: r.contextId,
        recipientId: r.recipientId,
        recipientName: r.recipientName,
        createdAt: r.createdAt,
        actedAt: r.actedAt,
        expiresAt: r.expiresAt,
      })),
    };
  }

  private async vercelListProjects(
    args: z.infer<typeof vercelListProjectsArgsSchema>,
    auth: McpAuthContext,
  ): Promise<Record<string, unknown>> {
    await this.assertIntegrationUse(auth, 'vercel');
    const accessToken = await this.vercelOAuth.getAccessToken(auth.organizationId);
    if (!accessToken) {
      return this.fail('MCP_NOT_CONNECTED', 'Vercel integration is not connected.');
    }

    const url = new URL('https://api.vercel.com/v9/projects');
    url.searchParams.set('limit', String(args.limit));

    const data = await this.fetchJson(url.toString(), accessToken);
    const projects = Array.isArray(data.projects) ? data.projects : [];
    return {
      provider: 'vercel',
      count: projects.length,
      items: projects.map((p: Record<string, unknown>) => ({
        id: p.id,
        name: p.name,
        framework: p.framework,
        latestDeployments: p.latestDeployments,
        updatedAt: p.updatedAt,
      })),
    };
  }

  private async vercelListDeployments(
    args: z.infer<typeof vercelListDeploymentsArgsSchema>,
    auth: McpAuthContext,
  ): Promise<Record<string, unknown>> {
    await this.assertIntegrationUse(auth, 'vercel');
    const accessToken = await this.vercelOAuth.getAccessToken(auth.organizationId);
    if (!accessToken) {
      return this.fail('MCP_NOT_CONNECTED', 'Vercel integration is not connected.');
    }

    const url = new URL('https://api.vercel.com/v6/deployments');
    url.searchParams.set('limit', String(args.limit));
    if (args.projectId) url.searchParams.set('projectId', args.projectId);
    if (args.state) url.searchParams.set('state', args.state);

    const data = await this.fetchJson(url.toString(), accessToken);
    const deployments = Array.isArray(data.deployments) ? data.deployments : [];

    return {
      provider: 'vercel',
      count: deployments.length,
      items: deployments.map((d: Record<string, unknown>) => ({
        id: d.uid ?? d.id,
        name: d.name,
        url: d.url,
        state: d.state,
        target: d.target,
        createdAt: d.createdAt,
      })),
    };
  }

  private async vercelGetDeployment(
    args: z.infer<typeof vercelGetDeploymentArgsSchema>,
    auth: McpAuthContext,
  ): Promise<Record<string, unknown>> {
    await this.assertIntegrationUse(auth, 'vercel');
    const accessToken = await this.vercelOAuth.getAccessToken(auth.organizationId);
    if (!accessToken) {
      return this.fail('MCP_NOT_CONNECTED', 'Vercel integration is not connected.');
    }

    const data = await this.fetchJson(
      `https://api.vercel.com/v13/deployments/${encodeURIComponent(args.deploymentId)}`,
      accessToken,
    );

    return {
      provider: 'vercel',
      item: {
        id: data.uid ?? data.id,
        name: data.name,
        url: data.url,
        state: data.state,
        target: data.target,
        createdAt: data.createdAt,
        inspectorUrl: data.inspectorUrl,
      },
    };
  }

  private async memoryProposeWrite(
    args: z.infer<typeof memoryProposeWriteArgsSchema>,
    auth: McpAuthContext,
  ): Promise<Record<string, unknown>> {
    const proposal = await this.agentProposals.createFromMcp(auth, {
      provider: 'memory',
      actionType: `memory:${args.type}`,
      payload: {
        type: args.type,
        content: args.content,
        sourceRef: args.sourceRef,
        confidence: args.confidence,
      },
    });

    return {
      status: 'pending',
      proposalId: proposal.id,
      provider: proposal.provider,
      actionType: proposal.actionType,
      createdAt: proposal.createdAt,
    };
  }

  private async integrationProposeAction(
    args: z.infer<typeof integrationProposeActionArgsSchema>,
    auth: McpAuthContext,
  ): Promise<Record<string, unknown>> {
    await this.assertIntegrationUse(auth, args.provider);

    const proposal = await this.agentProposals.createFromMcp(auth, {
      provider: 'integration',
      actionType: `${args.provider}:${args.actionType}`,
      payload: {
        provider: args.provider,
        actionType: args.actionType,
        payload: args.payload ?? {},
      },
    });

    return {
      status: 'pending',
      proposalId: proposal.id,
      provider: args.provider,
      actionType: args.actionType,
      createdAt: proposal.createdAt,
    };
  }

  private async fetchJson(url: string, accessToken: string): Promise<Record<string, unknown>> {
    let lastError: Error | null = null;

    for (let attempt = 1; attempt <= VERCEL_MAX_RETRIES; attempt += 1) {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), VERCEL_TIMEOUT_MS);
      try {
        const response = await fetch(url, {
          signal: controller.signal,
          headers: {
            Authorization: `Bearer ${accessToken}`,
            'Content-Type': 'application/json',
          },
        });

        const text = await response.text();
        const parsed = text ? (JSON.parse(text) as Record<string, unknown>) : {};
        if (!response.ok) {
          if (response.status >= 500 && attempt < VERCEL_MAX_RETRIES) {
            lastError = new Error(`Vercel API temporary failure (${response.status})`);
            continue;
          }
          throw new Error(`Vercel API request failed (${response.status}): ${JSON.stringify(parsed)}`);
        }
        return parsed;
      } catch (error) {
        lastError = error instanceof Error ? error : new Error('Unknown Vercel fetch error');
        if (attempt >= VERCEL_MAX_RETRIES) {
          throw lastError;
        }
      } finally {
        clearTimeout(timeout);
      }
    }

    throw lastError ?? new Error('Vercel API request failed');
  }

  private async buildRequestUser(auth: McpAuthContext): Promise<RequestUser> {
    const [membership] = await this.drizzle.db
      .select()
      .from(members)
      .where(and(eq(members.userId, auth.userId), eq(members.organizationId, auth.organizationId)))
      .limit(1);

    return {
      id: auth.userId,
      email: '',
      name: null,
      image: null,
      emailVerified: null,
      createdAt: new Date(),
      updatedAt: new Date(),
      session: {
        id: '',
        userId: auth.userId,
        token: '',
        expiresAt: new Date(Date.now() + 3600_000),
        createdAt: new Date(),
        updatedAt: new Date(),
        ipAddress: null,
        userAgent: null,
        activeOrganizationId: auth.organizationId,
      },
      activeOrganizationId: auth.organizationId,
      membership: membership
        ? {
            id: membership.id,
            organizationId: membership.organizationId,
            userId: membership.userId,
            role: membership.role,
            createdAt: membership.createdAt,
          }
        : null,
      permissions: [],
      slackIdentity: null,
    };
  }

  private async assertIntegrationUse(
    auth: McpAuthContext,
    integrationType: 'linear' | 'slack' | 'vercel',
  ): Promise<void> {
    const [membership] = await this.drizzle.db
      .select({ role: members.role })
      .from(members)
      .where(and(eq(members.userId, auth.userId), eq(members.organizationId, auth.organizationId)))
      .limit(1);

    const role = (membership?.role ?? 'member') as 'member' | 'admin' | 'owner';
    const canUse = await this.permissions.canUseIntegration(
      { userId: auth.userId, organizationId: auth.organizationId, role },
      integrationType,
    );

    if (!canUse) {
      throw new ForbiddenException(`You do not have access to ${integrationType} integration`);
    }
  }

  private trimByBudget(text: string, tokenBudget: number): string {
    if (!text) return text;
    const estimatedChars = Math.max(200, tokenBudget * 4);
    return text.length <= estimatedChars ? text : `${text.slice(0, estimatedChars)}\n\n...[trimmed]`;
  }

  private ok(data: Record<string, unknown>): Record<string, unknown> {
    const safeData = this.redactSensitive(data);
    return {
      content: [{ type: 'text', text: JSON.stringify(safeData, null, 2) }],
      data: safeData,
      isError: false,
    };
  }

  private fail(code: string, message: string): Record<string, unknown> {
    return {
      content: [{ type: 'text', text: JSON.stringify({ code, message }, null, 2) }],
      data: { code, message },
      isError: true,
    };
  }

  private redactSensitive(input: unknown): unknown {
    if (Array.isArray(input)) {
      return input.map((item) => this.redactSensitive(item));
    }
    if (!input || typeof input !== 'object') {
      return input;
    }

    const out: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(input as Record<string, unknown>)) {
      if (SENSITIVE_KEY_PATTERN.test(key)) {
        out[key] = '[REDACTED]';
      } else {
        out[key] = this.redactSensitive(value);
      }
    }
    return out;
  }
}
