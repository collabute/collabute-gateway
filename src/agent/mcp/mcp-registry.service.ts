import { BadRequestException, ForbiddenException, Injectable, Logger } from '@nestjs/common';
import { and, asc, count, desc, eq, gt, gte, ilike, inArray, lte, or } from 'drizzle-orm';
import { z } from 'zod';
import { MemoryInjectorService } from '@/intelligence/context-graph/services/memory-injector.service';
import {
  MEMORY_BODY_MAX_BYTES,
  MEMORY_SEARCH_MAX_LIMIT,
  UserMemoryNameConflictError,
  UserMemoryService,
  userMemoryNameSchema,
  userMemoryWriteSchema,
} from '@/intelligence/user-memory/user-memory.service';
import { USER_MEMORY_TYPES } from '@/database/schema';
import { DrizzleService } from '@/database/drizzle.service';
import {
  agentAccessTokens,
  bookingProviderConnections,
  caldavAccounts,
  externalTasks,
  googleOAuthTokens,
  microsoftOAuthTokens,
  calendarEvents,
  meetings,
  meetingParticipants,
  meetingSummaries,
  mcpOauthAccessTokens,
  mcpOauthGrants,
  members,
  notionConnections,
  slackMessageBuffer,
  slackSuggestions,
  slackWorkspaces,
  taskProviderConnections,
  transcriptionSegments,
  transcriptions,
  CODING_AGENT_PROVIDERS,
  type CodingAgentProvider,
} from '@/database/schema';
import type { RequestUser } from '@/identity/session/types';
import { Permission } from '@/identity/permissions/permissions.constants';
import type { RoleValue } from '@/identity/permissions/permissions.constants';
import { PermissionsService } from '@/identity/permissions/permissions.service';
import { ConfigService } from '@/core/config/config.service';
import {
  INTERNAL_CONTEXT_HEADER,
  INTERNAL_CONTEXT_TTL_MS,
  signInternalContext,
} from '@/edge/proxy/internal-context';
import { RetrievalService } from '@/intelligence/retrieval/retrieval.service';
import { buildMeetingAccessCondition } from '@/intelligence/retrieval/meeting-access-condition';
import { VercelOAuthService } from '@/integrations/vercel/vercel-oauth.service';
import { GithubAppService } from '@/integrations/github/github-app.service';
import { AgentProposalsService } from '@/agent/agent-proposals/agent-proposals.service';
import { ImplementationService } from '@/implementation/implementation.service';
import {
  CODING_AGENT_LABELS,
  CODING_AGENT_NAMES,
  CodingAgentProviderSchema,
  isCodingAgentProvider,
} from '@/integrations/coding-agents/coding-agents.types';
import { PosthogMcpOAuthService } from '@/integrations/posthog-mcp';
import {
  McpConnectorNotConnectedError,
  McpConnectorToolsService,
  McpConnectorUnavailableError,
  type McpConnectorProviderDefinition,
  type McpConnectorTool,
} from '@/integrations/mcp-connectors';
import {
  RemoteMcpHttpError,
  RemoteMcpResponseTooLargeError,
  RemoteMcpRpcError,
  RemoteMcpTimeoutError,
  RemoteMcpUrlError,
} from '@/integrations/mcp-connectors/remote-mcp.client';
import {
  NotionApiService,
  NotionNotConnectedError,
  NotionOauthService,
} from '@/integrations/notion';
import { MicrosoftOAuthService } from '@/integrations/microsoft-oauth/microsoft-oauth.service';
import {
  GmailNotConnectedError,
  GmailOAuthService,
} from '@/integrations/gmail-oauth/gmail-oauth.service';
import type { AgentTokenScope } from '@/agent/agent-tokens/agent-tokens.service';
import { notifyUserArgsSchema, resolveAgentLabel } from '@/product/inbox/agent-message';
import { AgentMessagesService } from '@/product/inbox/agent-messages.service';
import type {
  McpAuthContext,
  McpPromptDefinition,
  McpResourceDefinition,
  McpResourceTemplateDefinition,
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

/** Memories memory.list returns for a query when no limit is given. */
const MEMORY_LIST_SEARCH_DEFAULT_LIMIT = 10;

/** No arguments lists the whole index; `query` searches it by meaning instead. */
const memoryListArgsSchema = z
  .object({
    query: z.string().trim().min(1).max(2_000).optional(),
    limit: z.number().int().min(1).max(MEMORY_SEARCH_MAX_LIMIT).optional(),
  })
  .strict()
  .refine((args) => args.limit === undefined || args.query !== undefined, {
    message: 'limit only applies with query',
    path: ['limit'],
  });

const memoryNameArgsSchema = z.object({ name: userMemoryNameSchema }).strict();

const memoryWriteArgsSchema = userMemoryWriteSchema.strict();

const jiraSearchArgsSchema = z.object({
  query: z.string().trim().min(1).optional(),
  status: z.string().trim().min(1).optional(),
  assigneeUserId: z.string().trim().min(1).optional(),
  limit: z.number().int().min(1).max(100).default(20),
});

const jiraGetTaskArgsSchema = z.object({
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

const calendarListEventsArgsSchema = z.object({
  from: z.string().datetime({ offset: true }).optional(),
  to: z.string().datetime({ offset: true }).optional(),
  limit: z.number().int().min(1).max(100).default(20),
});

const calendarCreateEventArgsSchema = z.object({
  title: z.string().trim().min(1),
  startTime: z.string().datetime({ offset: true }),
  endTime: z.string().datetime({ offset: true }),
  attendees: z.array(z.string().email()).optional(),
  description: z.string().optional(),
  location: z.string().optional(),
});

const calendarUpdateEventArgsSchema = calendarCreateEventArgsSchema
  .partial()
  .extend({
    externalEventId: z.string().trim().min(1),
  })
  .refine(
    (value) =>
      Boolean(
        value.title ||
        value.startTime ||
        value.endTime ||
        value.attendees ||
        value.description ||
        value.location,
      ),
    { message: 'At least one calendar field must be provided' },
  );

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

const githubListRepositoriesArgsSchema = z.object({
  limit: z.number().int().min(1).max(100).default(20),
});

const githubSearchIssuesArgsSchema = z.object({
  query: z.string().trim().min(1),
  repository: z.string().trim().min(1).optional(),
  state: z.enum(['open', 'closed', 'all']).default('open'),
  limit: z.number().int().min(1).max(100).default(20),
});

const githubGetIssueArgsSchema = z.object({
  repository: z.string().trim().min(1),
  issueNumber: z.number().int().positive(),
});

const githubSearchPullRequestsArgsSchema = z.object({
  query: z.string().trim().min(1),
  repository: z.string().trim().min(1).optional(),
  state: z.enum(['open', 'closed', 'all']).default('open'),
  limit: z.number().int().min(1).max(100).default(20),
});

const githubGetPullRequestArgsSchema = z.object({
  repository: z.string().trim().min(1),
  pullNumber: z.number().int().positive(),
});

const githubGetFileArgsSchema = z.object({
  repository: z.string().trim().min(1),
  path: z.string().trim().min(1),
  ref: z.string().trim().min(1).optional(),
});

const githubListWorkflowRunsArgsSchema = z.object({
  repository: z.string().trim().min(1),
  limit: z.number().int().min(1).max(50).default(20),
});

const githubProposeActionArgsSchema = z.object({
  actionType: z.string().trim().min(1).default('launch_implementation'),
  payload: z.record(z.string(), z.unknown()).optional(),
});

const codingProposeImplementationArgsSchema = z.object({
  taskId: z.string().trim().min(1).optional(),
  title: z.string().trim().min(1).optional(),
  prompt: z.string().trim().min(1).optional(),
  provider: CodingAgentProviderSchema.optional(),
  repo: z.string().trim().min(1).optional(),
  branch: z.string().trim().min(1).optional(),
});

const posthogEmptyArgsSchema = z.object({});
const posthogProjectArgsSchema = z.object({
  projectId: z.string().trim().min(1).optional(),
});
const posthogListArgsSchema = z.object({
  projectId: z.string().trim().min(1).optional(),
  limit: z.number().int().min(1).max(100).default(20),
});
const posthogGetDashboardArgsSchema = z.object({
  projectId: z.string().trim().min(1).optional(),
  dashboardId: z.union([z.string().trim().min(1), z.number().int().positive()]),
});
const posthogGetInsightArgsSchema = z.object({
  projectId: z.string().trim().min(1).optional(),
  insightId: z.union([z.string().trim().min(1), z.number().int().positive()]),
});
const posthogAskAnalyticsArgsSchema = z.object({
  projectId: z.string().trim().min(1).optional(),
  question: z.string().trim().min(1),
});
const posthogValidateQueryArgsSchema = z.object({
  projectId: z.string().trim().min(1).optional(),
  query: z.string().trim().min(1),
});
const posthogRunQueryArgsSchema = z.object({
  projectId: z.string().trim().min(1).optional(),
  query: z.union([z.string().trim().min(1), z.record(z.string(), z.unknown())]),
});
const posthogErrorArgsSchema = z.object({
  projectId: z.string().trim().min(1).optional(),
  issueId: z.union([z.string().trim().min(1), z.number().int().positive()]),
});
const posthogWebAnalyticsDigestArgsSchema = z.object({
  projectId: z.string().trim().min(1).optional(),
});
const posthogLlmCostArgsSchema = z.object({
  projectId: z.string().trim().min(1).optional(),
  days: z.number().int().min(1).max(90).default(7),
});
const posthogDocsSearchArgsSchema = z.object({
  query: z.string().trim().min(1),
});

const notionSearchArgsSchema = z.object({
  query: z.string().trim().min(1),
  limit: z.number().int().min(1).max(25).default(10),
  objectType: z.enum(['page', 'data_source']).optional(),
});
const notionGetPageArgsSchema = z.object({
  pageId: z.string().trim().min(1),
  maxBlocks: z.number().int().min(1).max(1000).default(300),
});
const notionDataSourceRefSchema = z
  .object({
    dataSourceId: z.string().trim().min(1).optional(),
    databaseId: z.string().trim().min(1).optional(),
  })
  .refine((value) => Boolean(value.dataSourceId ?? value.databaseId), {
    message: 'Provide dataSourceId or databaseId',
  });
const notionQueryDataSourceArgsSchema = z.object({
  dataSourceId: z.string().trim().min(1).optional(),
  databaseId: z.string().trim().min(1).optional(),
  filter: z.record(z.string(), z.unknown()).optional(),
  sorts: z.array(z.record(z.string(), z.unknown())).optional(),
  limit: z.number().int().min(1).max(100).default(25),
  cursor: z.string().trim().min(1).optional(),
});
const notionCreatePageArgsSchema = z
  .object({
    parentPageId: z.string().trim().min(1).optional(),
    parentDataSourceId: z.string().trim().min(1).optional(),
    title: z.string().trim().min(1),
    markdown: z.string().optional(),
    properties: z.record(z.string(), z.unknown()).optional(),
  })
  .refine((value) => Boolean(value.parentPageId) !== Boolean(value.parentDataSourceId), {
    message: 'Provide exactly one of parentPageId or parentDataSourceId',
  });
const notionAppendToPageArgsSchema = z.object({
  pageId: z.string().trim().min(1),
  markdown: z.string().trim().min(1),
});
const notionUpdatePagePropertiesArgsSchema = z
  .object({
    pageId: z.string().trim().min(1),
    properties: z.record(z.string(), z.unknown()).optional(),
    archived: z.boolean().optional(),
  })
  .refine(
    (value) =>
      (value.properties && Object.keys(value.properties).length > 0) ||
      value.archived !== undefined,
    { message: 'Provide properties and/or archived' },
  );

const gmailEmptyArgsSchema = z.object({});
const gmailSearchMessagesArgsSchema = z.object({
  query: z.string().trim().min(1).optional(),
  labelIds: z.array(z.string().trim().min(1)).max(25).optional(),
  maxResults: z.number().int().min(1).max(25).default(10),
  pageToken: z.string().trim().min(1).optional(),
});
const gmailGetMessageArgsSchema = z.object({
  messageId: z.string().trim().min(1),
});
const gmailGetThreadArgsSchema = z.object({
  threadId: z.string().trim().min(1),
});
const gmailGetAttachmentArgsSchema = z.object({
  messageId: z.string().trim().min(1),
  attachmentId: z.string().trim().min(1),
  maxBytes: z.number().int().min(1).max(1_000_000).optional(),
});

const memoryProposeWriteArgsSchema = z.object({
  type: z.string().trim().min(1),
  content: z.string().trim().min(1),
  sourceRef: z.string().trim().min(1).optional(),
  confidence: z.number().min(0).max(1).optional(),
});

const integrationProposeActionArgsSchema = z.object({
  provider: z.enum(['linear', 'jira', 'slack', 'vercel', 'github', 'coding_agent']),
  actionType: z.string().trim().min(1),
  payload: z.record(z.string(), z.unknown()).optional(),
});

const meetingStatusSchema = z.enum([
  'SCHEDULED',
  'IN_PROGRESS',
  'PROCESSING',
  'TRANSCRIPT_READY',
  'COMPLETED',
  'FAILED',
]);
const defaultRecentMeetingStatuses: Array<z.infer<typeof meetingStatusSchema>> = [
  'IN_PROGRESS',
  'PROCESSING',
  'TRANSCRIPT_READY',
  'COMPLETED',
];

const meetingListRecentArgsSchema = z.object({
  limit: z.number().int().min(1).max(50).default(10),
  since: z.string().datetime({ offset: true }).optional(),
  statuses: z.array(meetingStatusSchema).min(1).max(6).optional(),
});

const meetingGetArgsSchema = z.object({
  meetingId: z.string().trim().min(1),
  query: z.string().trim().min(1).optional(),
  evidenceLimit: z.number().int().min(1).max(30).default(12),
  transcriptSnippetLimit: z.number().int().min(1).max(20).default(8),
});

const meetingGetTranscriptArgsSchema = z.object({
  meetingId: z.string().trim().min(1),
  offset: z.number().int().min(0).default(0),
  limit: z.number().int().min(1).max(200).default(200),
});

const meetingDeleteArgsSchema = z.object({
  meetingId: z.string().trim().min(1),
});

const meetingProposeTaskArgsSchema = z.object({
  meetingId: z.string().trim().min(1),
  title: z.string().trim().min(1),
  description: z.string().trim().min(1).optional(),
  assigneeUserId: z.string().trim().min(1).optional(),
  dueDate: z.string().date().optional(),
  priority: z.enum(['LOW', 'MEDIUM', 'HIGH', 'URGENT']).optional(),
  projectId: z.string().trim().min(1).optional(),
  sourceSnippetIds: z.array(z.string().trim().min(1)).max(50).optional(),
});

const SENSITIVE_KEY_PATTERN = /(token|secret|password|authorization|cookie|api[_-]?key|refresh)/i;
const VERCEL_TIMEOUT_MS = 10_000;
const VERCEL_MAX_RETRIES = 2;

const TOOL_SCOPE_REQUIREMENTS: Partial<Record<string, AgentTokenScope>> = {
  'memory.search': 'memory:read',
  'memory.get_bundle': 'memory:read',
  'memory.list': 'memory:read',
  'memory.read': 'memory:read',
  'memory.write': 'memory:write',
  'memory.delete': 'memory:write',
  'notify.user': 'notify:write',
  'meeting.list_recent': 'meeting:read',
  'meeting.get': 'meeting:read',
  'meeting.get_transcript': 'meeting:read',
  'meeting.delete': 'meeting:write',
  'jira.search_tasks': 'jira:read',
  'jira.get_task': 'jira:read',
  'slack.search_threads': 'slack:read',
  'slack.list_suggestions': 'slack:read',
  'calendar.list_events': 'calendar:read',
  'calendar.create_event': 'calendar:write',
  'calendar.update_event': 'calendar:write',
  'gmail.get_profile': 'gmail:read',
  'gmail.list_labels': 'gmail:read',
  'gmail.search_messages': 'gmail:read',
  'gmail.get_message': 'gmail:read',
  'gmail.get_thread': 'gmail:read',
  'gmail.get_attachment': 'gmail:read',
  'vercel.list_projects': 'vercel:read',
  'vercel.list_deployments': 'vercel:read',
  'vercel.get_deployment': 'vercel:read',
  'github.list_repositories': 'github:read',
  'github.search_issues': 'github:read',
  'github.get_issue': 'github:read',
  'github.search_pull_requests': 'github:read',
  'github.get_pull_request': 'github:read',
  'github.get_file': 'github:read',
  'github.list_workflow_runs': 'github:read',
  'github.propose_action': 'write:propose',
  'posthog.list_projects': 'posthog:read',
  'posthog.project_status': 'posthog:read',
  'posthog.list_dashboards': 'posthog:read',
  'posthog.get_dashboard': 'posthog:read',
  'posthog.list_insights': 'posthog:read',
  'posthog.get_insight': 'posthog:read',
  'posthog.ask_analytics': 'posthog:read',
  'posthog.validate_query': 'posthog:read',
  'posthog.run_query': 'posthog:read',
  'posthog.list_errors': 'posthog:read',
  'posthog.get_error': 'posthog:read',
  'posthog.web_analytics_digest': 'posthog:read',
  'posthog.llm_cost_summary': 'posthog:read',
  'posthog.search_docs': 'posthog:read',
  'notion.search': 'notion:read',
  'notion.get_page': 'notion:read',
  'notion.get_data_source': 'notion:read',
  'notion.query_data_source': 'notion:read',
  'notion.create_page': 'notion:write',
  'notion.append_to_page': 'notion:write',
  'notion.update_page_properties': 'notion:write',
  'memory.propose_write': 'write:propose',
  'integration.propose_action': 'write:propose',
  'coding.propose_implementation': 'write:propose',
  'meeting.propose_task_from_meeting': 'write:propose',
};

export type McpIntegrationProvider =
  | 'linear'
  | 'jira'
  | 'slack'
  | 'google_calendar'
  | 'outlook_calendar'
  | 'caldav_calendar'
  | 'calendly'
  | 'calcom'
  | 'vercel'
  | 'github'
  | 'posthog'
  | 'notion'
  | 'gmail';

const MCP_PROVIDER_TOOL_PREFIX: Record<McpIntegrationProvider, string> = {
  linear: 'linear.',
  jira: 'jira.',
  slack: 'slack.',
  google_calendar: 'calendar.',
  outlook_calendar: 'calendar.',
  caldav_calendar: 'calendar.',
  calendly: 'booking.',
  calcom: 'booking.',
  vercel: 'vercel.',
  github: 'github.',
  posthog: 'posthog.',
  notion: 'notion.',
  gmail: 'gmail.',
};

const MCP_PROVIDER_SCOPE: Record<McpIntegrationProvider, AgentTokenScope> = {
  linear: 'linear:read',
  jira: 'jira:read',
  slack: 'slack:read',
  google_calendar: 'calendar:read',
  outlook_calendar: 'calendar:read',
  caldav_calendar: 'calendar:read',
  calendly: 'calendar:read',
  calcom: 'calendar:read',
  vercel: 'vercel:read',
  github: 'github:read',
  posthog: 'posthog:read',
  notion: 'notion:read',
  gmail: 'gmail:read',
};

const MCP_PROVIDER_LABEL: Record<McpIntegrationProvider, string> = {
  linear: 'Linear',
  jira: 'Jira',
  slack: 'Slack',
  google_calendar: 'Google Calendar',
  outlook_calendar: 'Outlook Calendar',
  caldav_calendar: 'iCloud / CalDAV Calendar',
  calendly: 'Calendly',
  calcom: 'Cal.com',
  vercel: 'Vercel',
  github: 'GitHub',
  posthog: 'PostHog',
  notion: 'Notion',
  gmail: 'Gmail',
};

const RESOURCE_URIS = {
  capabilities: 'collabute://capabilities',
  playbooks: 'collabute://playbooks',
  toolGuidance: 'collabute://tool-guidance',
} as const;

const RESOURCE_TEMPLATES: McpResourceTemplateDefinition[] = [
  {
    uriTemplate: 'collabute://playbooks/{workflow}',
    name: 'Collabute MCP Playbook',
    description: 'Get one workflow playbook by key (for example meeting-to-task).',
    mimeType: 'application/json',
  },
  {
    uriTemplate: 'collabute://tool-guidance/{toolName}',
    name: 'Collabute MCP Tool Guidance',
    description: 'Get per-tool usage guidance, required scope, and examples.',
    mimeType: 'application/json',
  },
];

const PLAYBOOKS: Record<string, Record<string, unknown>> = {
  'meeting-to-task': {
    title: 'Recent meetings to task proposal',
    goal: 'Turn meeting evidence into a safe task proposal.',
    requiredScopes: ['meeting:read', 'write:propose'],
    sequence: [
      {
        step: 1,
        tool: 'meeting.list_recent',
        why: 'Find deterministic recent meetings for the user organization.',
      },
      {
        step: 2,
        tool: 'meeting.get',
        why: 'Gather summary, memory evidence, and transcript snippets.',
      },
      {
        step: 3,
        tool: 'meeting.propose_task_from_meeting',
        why: 'Create a pending proposal using cited snippet ids (safe write path).',
      },
    ],
    avoid: ['Do not call meeting.get_transcript unless user asks for full transcript text.'],
  },
  'incident-triage': {
    title: 'Deployment incident triage',
    goal: 'Correlate deployment failures with communication context.',
    requiredScopes: ['vercel:read', 'slack:read', 'memory:read'],
    sequence: [
      {
        step: 1,
        tool: 'vercel.list_deployments',
        why: 'Find failing deployments and affected projects.',
      },
      {
        step: 2,
        tool: 'slack.search_threads',
        why: 'Pull incident discussion context and ownership signals.',
      },
      {
        step: 3,
        tool: 'memory.search',
        why: 'Retrieve cross-source prior decisions and action context.',
      },
    ],
  },
  'planning-status': {
    title: 'Planning and execution status',
    goal: 'Summarize planned work versus current execution signals.',
    requiredScopes: ['meeting:read', 'memory:read'],
    sequence: [
      {
        step: 1,
        tool: 'meeting.list_recent',
        why: 'Connect current work to recent planning meetings.',
      },
      {
        step: 2,
        tool: 'memory.get_bundle',
        why: 'Produce compact context package for response synthesis.',
      },
    ],
  },
};

export class McpScopeError extends Error {
  constructor(
    public readonly requiredScope: AgentTokenScope,
    public readonly toolName: string,
  ) {
    super(`Tool ${toolName} requires scope ${requiredScope}`);
  }
}

export class McpIntegrationAccessError extends Error {
  constructor(public readonly provider: McpIntegrationProvider) {
    super(`You do not have access to ${provider} integration`);
  }
}

@Injectable()
export class McpRegistryService {
  private readonly logger = new Logger(McpRegistryService.name);

  constructor(
    private readonly memoryInjector: MemoryInjectorService,
    private readonly retrievalService: RetrievalService,
    private readonly drizzle: DrizzleService,
    private readonly permissions: PermissionsService,
    private readonly vercelOAuth: VercelOAuthService,
    private readonly githubApp: GithubAppService,
    private readonly agentProposals: AgentProposalsService,
    private readonly implementations: ImplementationService,
    private readonly posthog: PosthogMcpOAuthService,
    private readonly microsoftOAuth: MicrosoftOAuthService,
    private readonly notionOauth: NotionOauthService,
    private readonly notionApi: NotionApiService,
    private readonly gmailOAuth: GmailOAuthService,
    private readonly config: ConfigService,
    private readonly connectorTools: McpConnectorToolsService,
    private readonly userMemory: UserMemoryService,
    private readonly agentMessages: AgentMessagesService,
  ) {}

  listTools(availableScopes?: string[]): { tools: McpToolDefinition[] } {
    const tools: McpToolDefinition[] = [
      {
        name: 'system.ping',
        description:
          'Health check for MCP connectivity and tenant resolution. Use first when troubleshooting MCP setup.',
        inputSchema: { type: 'object', properties: {}, additionalProperties: false },
        annotations: {
          title: 'System Ping',
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
        },
      },
      {
        name: 'memory.search',
        description:
          'Semantic memory retrieval across organization context. Best for broad historical context and decisions.',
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
        annotations: {
          title: 'Search Memory',
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
        },
      },
      {
        name: 'memory.get_bundle',
        description:
          'Build an intent-specific context bundle sized to token budget. Use after retrieval when preparing a grounded response.',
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
        annotations: {
          title: 'Get Memory Bundle',
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
        },
      },
      {
        name: 'memory.list',
        description:
          "Index of everything Flow remembers about the user: one line per memory with its name, type and description. Pass query to find what is remembered about a topic by meaning, e.g. 'pricing' or 'how they like reports': the closest memories come first. Read a memory's full text with memory.read.",
        inputSchema: {
          type: 'object',
          properties: {
            query: {
              type: 'string',
              description:
                'Optional. Searches the memories by meaning and returns the closest, best first.',
            },
            limit: {
              type: 'integer',
              minimum: 1,
              maximum: MEMORY_SEARCH_MAX_LIMIT,
              description: `Optional, with query only: most memories to return (default ${MEMORY_LIST_SEARCH_DEFAULT_LIMIT}).`,
            },
          },
          additionalProperties: false,
        },
        annotations: {
          title: 'List Memories',
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
        },
      },
      {
        name: 'memory.read',
        description: 'Read one memory about the user by its name (from memory.list).',
        inputSchema: {
          type: 'object',
          properties: { name: { type: 'string', description: 'Kebab-case memory name.' } },
          required: ['name'],
          additionalProperties: false,
        },
        annotations: {
          title: 'Read Memory',
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
        },
      },
      {
        name: 'memory.write',
        description:
          'Save something durable about the user (a fact, preference, decision or context) for future conversations. With the name of an existing memory, rewrites it; content matching an existing memory updates that one instead of adding a copy.',
        inputSchema: {
          type: 'object',
          properties: {
            name: {
              type: 'string',
              description:
                'Optional kebab-case name, e.g. "prefers-morning-meetings". Derived from the title when omitted.',
            },
            title: { type: 'string', description: 'Short title.' },
            description: {
              type: 'string',
              description: 'One line saying what the memory is about; shown in memory.list.',
            },
            type: { type: 'string', enum: [...USER_MEMORY_TYPES] },
            body: {
              type: 'string',
              description: `The memory itself, as markdown. At most ${MEMORY_BODY_MAX_BYTES / 1024} KB.`,
            },
          },
          required: ['title', 'description', 'type', 'body'],
          additionalProperties: false,
        },
        annotations: {
          title: 'Write Memory',
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: true,
        },
      },
      {
        name: 'memory.delete',
        description:
          'Delete one memory about the user by name. Use when the user asks Flow to forget something or a memory is wrong.',
        inputSchema: {
          type: 'object',
          properties: { name: { type: 'string', description: 'Kebab-case memory name.' } },
          required: ['name'],
          additionalProperties: false,
        },
        annotations: {
          title: 'Delete Memory',
          readOnlyHint: false,
          destructiveHint: true,
          idempotentHint: true,
        },
      },
      {
        name: 'notify.user',
        description:
          "Send the user a message in their Collabute inbox (Activity › Inbox), pushed live to the desktop app. Use when a long task finishes, needs the user's input, or found something they should see. The message is signed with this connection's name. At most 30 per hour.",
        inputSchema: {
          type: 'object',
          properties: {
            title: { type: 'string', description: 'Short headline, 1-120 characters.' },
            body: { type: 'string', description: 'Optional detail, up to 2000 characters.' },
            actionUrl: {
              type: 'string',
              description:
                'Optional link opened from the message: an app path starting with "/", a collabute:// URL, or an https:// URL.',
            },
            priority: { type: 'string', enum: ['normal', 'high'] },
          },
          required: ['title'],
          additionalProperties: false,
        },
        annotations: {
          title: 'Notify User',
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: false,
        },
      },
      {
        name: 'meeting.list_recent',
        description:
          'Deterministic recent-meeting discovery. Use before meeting.get for meeting-first workflows.',
        inputSchema: {
          type: 'object',
          properties: {
            limit: { type: 'number' },
            since: { type: 'string', format: 'date-time' },
            statuses: {
              type: 'array',
              items: {
                type: 'string',
                enum: [
                  'SCHEDULED',
                  'IN_PROGRESS',
                  'PROCESSING',
                  'TRANSCRIPT_READY',
                  'COMPLETED',
                  'FAILED',
                ],
              },
            },
          },
          additionalProperties: false,
        },
        annotations: {
          title: 'List Recent Meetings',
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
        },
      },
      {
        name: 'meeting.get',
        description:
          'Get one meeting with summary, embedding-ranked memory evidence, and cited transcript snippets.',
        inputSchema: {
          type: 'object',
          properties: {
            meetingId: { type: 'string' },
            query: { type: 'string' },
            evidenceLimit: { type: 'number' },
            transcriptSnippetLimit: { type: 'number' },
          },
          required: ['meetingId'],
          additionalProperties: false,
        },
        annotations: {
          title: 'Get Meeting Context',
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
        },
      },
      {
        name: 'meeting.get_transcript',
        description:
          'Explicit full transcript access with pagination. Use only when user requests full transcript text.',
        inputSchema: {
          type: 'object',
          properties: {
            meetingId: { type: 'string' },
            offset: { type: 'number' },
            limit: { type: 'number' },
          },
          required: ['meetingId'],
          additionalProperties: false,
        },
        annotations: {
          title: 'Get Meeting Transcript',
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
        },
      },
      {
        name: 'meeting.delete',
        description:
          'Permanently delete one meeting and its stored content. Only call after the user explicitly asks to delete that specific meeting.',
        inputSchema: {
          type: 'object',
          properties: {
            meetingId: { type: 'string' },
          },
          required: ['meetingId'],
          additionalProperties: false,
        },
        annotations: {
          title: 'Delete Meeting',
          readOnlyHint: false,
          destructiveHint: true,
          idempotentHint: false,
        },
      },
      {
        name: 'jira.search_tasks',
        description:
          'Search normalized Jira tasks cached in Collabute. Use for project status and task lookup.',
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
        annotations: {
          title: 'Search Jira Tasks',
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
        },
      },
      {
        name: 'jira.get_task',
        description: 'Get one normalized Jira task by external task id/key.',
        inputSchema: {
          type: 'object',
          properties: { externalTaskId: { type: 'string' } },
          required: ['externalTaskId'],
          additionalProperties: false,
        },
        annotations: {
          title: 'Get Jira Task',
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
        },
      },
      {
        name: 'slack.search_threads',
        description:
          'Search Slack threads/messages indexed in Collabute. Use for conversation context and ownership clues.',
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
        annotations: {
          title: 'Search Slack Threads',
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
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
        annotations: {
          title: 'List Slack Suggestions',
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
        },
      },
      {
        name: 'calendar.list_events',
        description:
          'List upcoming Google, Outlook, and CalDAV (iCloud, Fastmail, Nextcloud, ...) calendar events for the authenticated user from Collabute synced calendar data.',
        inputSchema: {
          type: 'object',
          properties: {
            from: { type: 'string', format: 'date-time' },
            to: { type: 'string', format: 'date-time' },
            limit: { type: 'number' },
          },
          additionalProperties: false,
        },
        annotations: {
          title: 'List Calendar Events',
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
        },
      },
      {
        name: 'calendar.create_event',
        description:
          'Create an Outlook Calendar event for the authenticated user. Requires a connected Outlook calendar.',
        inputSchema: {
          type: 'object',
          properties: {
            title: { type: 'string' },
            startTime: { type: 'string', format: 'date-time' },
            endTime: { type: 'string', format: 'date-time' },
            attendees: { type: 'array', items: { type: 'string', format: 'email' } },
            description: { type: 'string' },
            location: { type: 'string' },
          },
          required: ['title', 'startTime', 'endTime'],
          additionalProperties: false,
        },
        annotations: {
          title: 'Create Outlook Calendar Event',
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: false,
        },
      },
      {
        name: 'calendar.update_event',
        description:
          'Update an Outlook Calendar event by external Outlook event id. Google Calendar writes are not enabled.',
        inputSchema: {
          type: 'object',
          properties: {
            externalEventId: { type: 'string' },
            title: { type: 'string' },
            startTime: { type: 'string', format: 'date-time' },
            endTime: { type: 'string', format: 'date-time' },
            attendees: { type: 'array', items: { type: 'string', format: 'email' } },
            description: { type: 'string' },
            location: { type: 'string' },
          },
          required: ['externalEventId'],
          additionalProperties: false,
        },
        annotations: {
          title: 'Update Outlook Calendar Event',
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: false,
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
        annotations: {
          title: 'List Vercel Projects',
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
        },
      },
      {
        name: 'vercel.list_deployments',
        description:
          'List deployments from connected Vercel integration. Useful for release and incident triage.',
        inputSchema: {
          type: 'object',
          properties: {
            projectId: { type: 'string' },
            state: { type: 'string' },
            limit: { type: 'number' },
          },
          additionalProperties: false,
        },
        annotations: {
          title: 'List Vercel Deployments',
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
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
        annotations: {
          title: 'Get Vercel Deployment',
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
        },
      },
      {
        name: 'github.list_repositories',
        description: 'List repositories available to the connected GitHub App installation.',
        inputSchema: {
          type: 'object',
          properties: { limit: { type: 'number' } },
          additionalProperties: false,
        },
        annotations: {
          title: 'List GitHub Repositories',
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
        },
      },
      {
        name: 'github.search_issues',
        description: 'Search GitHub issues available to the connected GitHub App installation.',
        inputSchema: {
          type: 'object',
          properties: {
            query: { type: 'string' },
            repository: { type: 'string' },
            state: { type: 'string', enum: ['open', 'closed', 'all'] },
            limit: { type: 'number' },
          },
          required: ['query'],
          additionalProperties: false,
        },
        annotations: {
          title: 'Search GitHub Issues',
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
        },
      },
      {
        name: 'github.get_issue',
        description: 'Get one GitHub issue by repository and issue number.',
        inputSchema: {
          type: 'object',
          properties: {
            repository: { type: 'string' },
            issueNumber: { type: 'number' },
          },
          required: ['repository', 'issueNumber'],
          additionalProperties: false,
        },
        annotations: {
          title: 'Get GitHub Issue',
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
        },
      },
      {
        name: 'github.search_pull_requests',
        description:
          'Search GitHub pull requests available to the connected GitHub App installation.',
        inputSchema: {
          type: 'object',
          properties: {
            query: { type: 'string' },
            repository: { type: 'string' },
            state: { type: 'string', enum: ['open', 'closed', 'all'] },
            limit: { type: 'number' },
          },
          required: ['query'],
          additionalProperties: false,
        },
        annotations: {
          title: 'Search GitHub Pull Requests',
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
        },
      },
      {
        name: 'github.get_pull_request',
        description: 'Get one GitHub pull request by repository and pull number.',
        inputSchema: {
          type: 'object',
          properties: {
            repository: { type: 'string' },
            pullNumber: { type: 'number' },
          },
          required: ['repository', 'pullNumber'],
          additionalProperties: false,
        },
        annotations: {
          title: 'Get GitHub Pull Request',
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
        },
      },
      {
        name: 'github.get_file',
        description: 'Read a file from a connected GitHub repository.',
        inputSchema: {
          type: 'object',
          properties: {
            repository: { type: 'string' },
            path: { type: 'string' },
            ref: { type: 'string' },
          },
          required: ['repository', 'path'],
          additionalProperties: false,
        },
        annotations: {
          title: 'Get GitHub File',
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
        },
      },
      {
        name: 'github.list_workflow_runs',
        description: 'List recent GitHub Actions workflow runs for a repository.',
        inputSchema: {
          type: 'object',
          properties: {
            repository: { type: 'string' },
            limit: { type: 'number' },
          },
          required: ['repository'],
          additionalProperties: false,
        },
        annotations: {
          title: 'List GitHub Workflow Runs',
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
        },
      },
      {
        name: 'github.propose_action',
        description: `Create a pending coding-agent proposal. Does not launch ${CODING_AGENT_NAMES} until approved.`,
        inputSchema: {
          type: 'object',
          properties: {
            actionType: { type: 'string' },
            payload: { type: 'object' },
          },
          additionalProperties: false,
        },
        annotations: {
          title: 'Propose GitHub Coding Action',
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: false,
        },
      },
      {
        name: 'posthog.list_projects',
        description: 'List PostHog projects available to the connected account.',
        inputSchema: { type: 'object', properties: {}, additionalProperties: false },
        annotations: {
          title: 'List PostHog Projects',
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
        },
      },
      {
        name: 'posthog.project_status',
        description:
          'Verify PostHog project metadata/access for one available project. This is not a product-health or latest-status signal.',
        inputSchema: {
          type: 'object',
          properties: { projectId: { type: 'string' } },
          additionalProperties: false,
        },
        annotations: {
          title: 'PostHog Project Status',
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
        },
      },
      {
        name: 'posthog.list_dashboards',
        description: 'List dashboards from one PostHog project.',
        inputSchema: {
          type: 'object',
          properties: { projectId: { type: 'string' }, limit: { type: 'number' } },
          additionalProperties: false,
        },
        annotations: {
          title: 'List PostHog Dashboards',
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
        },
      },
      {
        name: 'posthog.get_dashboard',
        description: 'Get a dashboard from one PostHog project.',
        inputSchema: {
          type: 'object',
          properties: {
            projectId: { type: 'string' },
            dashboardId: { oneOf: [{ type: 'string' }, { type: 'number' }] },
          },
          required: ['dashboardId'],
          additionalProperties: false,
        },
        annotations: {
          title: 'Get PostHog Dashboard',
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
        },
      },
      {
        name: 'posthog.list_insights',
        description: 'List saved insights from one PostHog project.',
        inputSchema: {
          type: 'object',
          properties: { projectId: { type: 'string' }, limit: { type: 'number' } },
          additionalProperties: false,
        },
        annotations: {
          title: 'List PostHog Insights',
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
        },
      },
      {
        name: 'posthog.get_insight',
        description: 'Get a saved insight from one PostHog project.',
        inputSchema: {
          type: 'object',
          properties: {
            projectId: { type: 'string' },
            insightId: { oneOf: [{ type: 'string' }, { type: 'number' }] },
          },
          required: ['insightId'],
          additionalProperties: false,
        },
        annotations: {
          title: 'Get PostHog Insight',
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
        },
      },
      {
        name: 'posthog.ask_analytics',
        description: 'Ask an analytics question against one PostHog project.',
        inputSchema: {
          type: 'object',
          properties: { projectId: { type: 'string' }, question: { type: 'string' } },
          required: ['question'],
          additionalProperties: false,
        },
        annotations: {
          title: 'Ask PostHog Analytics',
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: false,
        },
      },
      {
        name: 'posthog.validate_query',
        description: 'Validate a HogQL query without executing it.',
        inputSchema: {
          type: 'object',
          properties: { projectId: { type: 'string' }, query: { type: 'string' } },
          required: ['query'],
          additionalProperties: false,
        },
        annotations: {
          title: 'Validate PostHog Query',
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
        },
      },
      {
        name: 'posthog.run_query',
        description:
          'Run a read-only PostHog query object or HogQL query. Prefer this for precise source/referrer, week-over-week, breakdown, and comparison questions when exact numbers are needed.',
        inputSchema: {
          type: 'object',
          properties: {
            projectId: { type: 'string' },
            query: { oneOf: [{ type: 'string' }, { type: 'object' }] },
          },
          required: ['query'],
          additionalProperties: false,
        },
        annotations: {
          title: 'Run PostHog Query',
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: false,
        },
      },
      {
        name: 'posthog.list_errors',
        description: 'List error tracking issues from one PostHog project.',
        inputSchema: {
          type: 'object',
          properties: { projectId: { type: 'string' }, limit: { type: 'number' } },
          additionalProperties: false,
        },
        annotations: {
          title: 'List PostHog Errors',
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
        },
      },
      {
        name: 'posthog.get_error',
        description: 'Get one PostHog error tracking issue.',
        inputSchema: {
          type: 'object',
          properties: {
            projectId: { type: 'string' },
            issueId: { oneOf: [{ type: 'string' }, { type: 'number' }] },
          },
          required: ['issueId'],
          additionalProperties: false,
        },
        annotations: {
          title: 'Get PostHog Error',
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
        },
      },
      {
        name: 'posthog.web_analytics_digest',
        description: 'Get a PostHog web analytics weekly digest for one project.',
        inputSchema: {
          type: 'object',
          properties: { projectId: { type: 'string' } },
          additionalProperties: false,
        },
        annotations: {
          title: 'PostHog Web Analytics Digest',
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
        },
      },
      {
        name: 'posthog.llm_cost_summary',
        description: 'Get LLM daily cost totals from PostHog LLM analytics.',
        inputSchema: {
          type: 'object',
          properties: { projectId: { type: 'string' }, days: { type: 'number' } },
          additionalProperties: false,
        },
        annotations: {
          title: 'PostHog LLM Cost Summary',
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
        },
      },
      {
        name: 'posthog.search_docs',
        description: 'Search PostHog documentation.',
        inputSchema: {
          type: 'object',
          properties: { query: { type: 'string' } },
          required: ['query'],
          additionalProperties: false,
        },
        annotations: {
          title: 'Search PostHog Docs',
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
        },
      },
      {
        name: 'notion.search',
        description:
          'Search Notion pages and databases by title. Notion search only matches page/database titles, not body text — search first, then read pages with notion.get_page.',
        inputSchema: {
          type: 'object',
          properties: {
            query: { type: 'string' },
            limit: { type: 'number' },
            objectType: { type: 'string', enum: ['page', 'data_source'] },
          },
          required: ['query'],
          additionalProperties: false,
        },
        annotations: {
          title: 'Search Notion',
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
        },
      },
      {
        name: 'notion.get_page',
        description:
          'Fetch a Notion page by ID or URL. Returns title, url, flattened properties, and the page body as markdown (with a truncated flag when content exceeds maxBlocks).',
        inputSchema: {
          type: 'object',
          properties: {
            pageId: { type: 'string' },
            maxBlocks: { type: 'number' },
          },
          required: ['pageId'],
          additionalProperties: false,
        },
        annotations: {
          title: 'Get Notion Page',
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
        },
      },
      {
        name: 'notion.get_data_source',
        description:
          'Fetch a Notion database schema (property names, types, select/status options). Call this before querying with filters or creating/updating database rows.',
        inputSchema: {
          type: 'object',
          properties: {
            dataSourceId: { type: 'string' },
            databaseId: { type: 'string' },
          },
          additionalProperties: false,
        },
        annotations: {
          title: 'Get Notion Database Schema',
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
        },
      },
      {
        name: 'notion.query_data_source',
        description:
          'Query rows of a Notion database with optional Notion filter/sorts JSON. Returns rows with flattened property values and a nextCursor for pagination.',
        inputSchema: {
          type: 'object',
          properties: {
            dataSourceId: { type: 'string' },
            databaseId: { type: 'string' },
            filter: { type: 'object' },
            sorts: { type: 'array', items: { type: 'object' } },
            limit: { type: 'number' },
            cursor: { type: 'string' },
          },
          additionalProperties: false,
        },
        annotations: {
          title: 'Query Notion Database',
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
        },
      },
      {
        name: 'notion.create_page',
        description:
          'Create a Notion page under a parent page, or as a row in a database. Body is markdown; database row properties are flattened JSON (get the schema first).',
        inputSchema: {
          type: 'object',
          properties: {
            parentPageId: { type: 'string' },
            parentDataSourceId: { type: 'string' },
            title: { type: 'string' },
            markdown: { type: 'string' },
            properties: { type: 'object' },
          },
          required: ['title'],
          additionalProperties: false,
        },
        annotations: {
          title: 'Create Notion Page',
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: false,
        },
      },
      {
        name: 'notion.append_to_page',
        description:
          'Append markdown content to the end of an existing Notion page. Append-only; existing content is never modified.',
        inputSchema: {
          type: 'object',
          properties: {
            pageId: { type: 'string' },
            markdown: { type: 'string' },
          },
          required: ['pageId', 'markdown'],
          additionalProperties: false,
        },
        annotations: {
          title: 'Append To Notion Page',
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: false,
        },
      },
      {
        name: 'notion.update_page_properties',
        description:
          'Update properties of a Notion page or database row (title, status, select, date, etc.) and optionally archive it. Get the database schema first for property names/types.',
        inputSchema: {
          type: 'object',
          properties: {
            pageId: { type: 'string' },
            properties: { type: 'object' },
            archived: { type: 'boolean' },
          },
          required: ['pageId'],
          additionalProperties: false,
        },
        annotations: {
          title: 'Update Notion Page Properties',
          readOnlyHint: false,
          destructiveHint: true,
          idempotentHint: false,
        },
      },
      {
        name: 'gmail.get_profile',
        description:
          'Get the connected Gmail mailbox profile and message/thread counts for the authenticated user. Read-only.',
        inputSchema: { type: 'object', properties: {}, additionalProperties: false },
        annotations: {
          title: 'Get Gmail Profile',
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
        },
      },
      {
        name: 'gmail.list_labels',
        description:
          'List Gmail system and user labels in the authenticated user mailbox. Read-only.',
        inputSchema: { type: 'object', properties: {}, additionalProperties: false },
        annotations: {
          title: 'List Gmail Labels',
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
        },
      },
      {
        name: 'gmail.search_messages',
        description:
          'Search the authenticated user Gmail mailbox with Gmail search syntax, labels, and pagination. Returns complete message content and attachment metadata for each matched result. Read-only.',
        inputSchema: {
          type: 'object',
          properties: {
            query: { type: 'string' },
            labelIds: { type: 'array', items: { type: 'string' } },
            maxResults: { type: 'number', minimum: 1, maximum: 25 },
            pageToken: { type: 'string' },
          },
          additionalProperties: false,
        },
        annotations: {
          title: 'Search Gmail Messages',
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
        },
      },
      {
        name: 'gmail.get_message',
        description:
          'Read one Gmail message by ID, including headers, plain-text and HTML body, labels, and attachment metadata. Read-only.',
        inputSchema: {
          type: 'object',
          properties: { messageId: { type: 'string' } },
          required: ['messageId'],
          additionalProperties: false,
        },
        annotations: {
          title: 'Get Gmail Message',
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
        },
      },
      {
        name: 'gmail.get_thread',
        description:
          'Read a Gmail conversation thread by ID, including every returned message body and attachment metadata. Read-only.',
        inputSchema: {
          type: 'object',
          properties: { threadId: { type: 'string' } },
          required: ['threadId'],
          additionalProperties: false,
        },
        annotations: {
          title: 'Get Gmail Thread',
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
        },
      },
      {
        name: 'gmail.get_attachment',
        description:
          'Read an attachment by Gmail message ID and attachment ID. Returns bounded base64url bytes; use attachment metadata from get_message or get_thread first. Read-only.',
        inputSchema: {
          type: 'object',
          properties: {
            messageId: { type: 'string' },
            attachmentId: { type: 'string' },
            maxBytes: { type: 'number', minimum: 1, maximum: 1000000 },
          },
          required: ['messageId', 'attachmentId'],
          additionalProperties: false,
        },
        annotations: {
          title: 'Get Gmail Attachment',
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
        },
      },
      {
        name: 'memory.propose_write',
        description:
          'Create a pending proposal to write memory data. This does not mutate data immediately.',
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
        annotations: {
          title: 'Propose Memory Write',
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: false,
        },
      },
      {
        name: 'coding.propose_implementation',
        description: `Create a pending proposal to launch a coding agent (${CODING_AGENT_NAMES}). If taskId is omitted, creates a Collabute task from title/prompt first. Does not start the agent until a human approves. Never guess the repository — pass repo as owner/name or rely on an existing repo binding.`,
        inputSchema: {
          type: 'object',
          properties: {
            taskId: { type: 'string' },
            title: { type: 'string' },
            prompt: { type: 'string' },
            provider: { type: 'string', enum: [...CODING_AGENT_PROVIDERS] },
            repo: { type: 'string' },
            branch: { type: 'string' },
          },
          additionalProperties: false,
        },
        annotations: {
          title: 'Propose Implementation',
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: false,
        },
      },
      {
        name: 'integration.propose_action',
        description:
          'Create a pending proposal for integration action (Linear/Jira/Slack/Vercel/GitHub/coding agent). No direct external mutation.',
        inputSchema: {
          type: 'object',
          properties: {
            provider: {
              type: 'string',
              enum: ['linear', 'jira', 'slack', 'vercel', 'github', 'coding_agent'],
            },
            actionType: { type: 'string' },
            payload: { type: 'object' },
          },
          required: ['provider', 'actionType'],
          additionalProperties: false,
        },
        annotations: {
          title: 'Propose Integration Action',
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: false,
        },
      },
      {
        name: 'meeting.propose_task_from_meeting',
        description:
          'Create a pending proposal for creating a task (Linear/Jira) from meeting evidence with snippet citations.',
        inputSchema: {
          type: 'object',
          properties: {
            meetingId: { type: 'string' },
            title: { type: 'string' },
            description: { type: 'string' },
            assigneeUserId: { type: 'string' },
            dueDate: { type: 'string', format: 'date' },
            priority: { type: 'string', enum: ['LOW', 'MEDIUM', 'HIGH', 'URGENT'] },
            projectId: { type: 'string' },
            sourceSnippetIds: {
              type: 'array',
              items: { type: 'string' },
            },
          },
          required: ['meetingId', 'title'],
          additionalProperties: false,
        },
        annotations: {
          title: 'Propose Task From Meeting',
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: false,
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

  async listToolsForAuth(auth: McpAuthContext): Promise<{ tools: McpToolDefinition[] }> {
    const listed = this.listTools(auth.scopes);

    // Several providers share a prefix (calendar.*); hide a prefix only when
    // none of the providers behind it is connected.
    const prefixConnected = new Map<string, boolean>();
    for (const provider of Object.keys(MCP_PROVIDER_TOOL_PREFIX) as McpIntegrationProvider[]) {
      const requiredScope = MCP_PROVIDER_SCOPE[provider];
      if (!auth.scopes.includes(requiredScope)) continue;

      const prefix = MCP_PROVIDER_TOOL_PREFIX[provider];
      if (prefixConnected.get(prefix)) continue;

      const connected = await this.hasConnectedIntegrationForAuth(auth, provider).catch(
        () => false,
      );
      prefixConnected.set(prefix, connected);
    }

    const unavailablePrefixes = [...prefixConnected]
      .filter(([, connected]) => !connected)
      .map(([prefix]) => prefix);
    const tools = listed.tools.filter(
      (tool) => !unavailablePrefixes.some((prefix) => tool.name.startsWith(prefix)),
    );

    // Remote MCP connector tools are appended after the prefix filter above:
    // `linear.<tool>` from the user's own Linear MCP connection must not be
    // hidden just because the org-level Linear integration is not connected.
    return { tools: [...tools, ...(await this.listConnectorTools(auth))] };
  }

  /**
   * Tools from the user's remote MCP connectors. Read-only tools need the
   * provider's read scope; every other tool needs its write scope. The write
   * scope is never in DEFAULT_AGENT_TOKEN_SCOPES: a token carries it only when
   * it was asked for by name (a PAT created with it, an OAuth client whose
   * consent page listed it, or an internal token meeting-service mints for one
   * confirmed write). This registry checks the scope; it does not ask the user.
   */
  private async listConnectorTools(auth: McpAuthContext): Promise<McpToolDefinition[]> {
    const scopes = new Set(auth.scopes);
    const providers = this.connectorTools
      .listProviders()
      .filter((provider) => scopes.has(provider.readScope));
    if (providers.length === 0) return [];

    const staticNames = new Set(this.listTools().tools.map((tool) => tool.name));
    const connectorTools = await this.connectorTools
      .listToolsForUser(auth.userId)
      .catch((error): McpConnectorTool[] => {
        this.logger.warn(`Listing MCP connector tools failed: ${String(error)}`);
        return [];
      });

    return connectorTools
      .filter((tool) => providers.includes(tool.provider))
      .filter((tool) => !staticNames.has(tool.name))
      .filter((tool) => tool.readOnly || scopes.has(tool.provider.writeScope))
      .map((tool) => ({
        name: tool.name,
        description: tool.description,
        inputSchema: tool.inputSchema,
        annotations: tool.annotations,
      }));
  }

  async callTool(input: {
    name: string;
    args: Record<string, unknown>;
    auth: McpAuthContext;
  }): Promise<Record<string, unknown>> {
    this.assertScopeForTool(input.name, input.auth.scopes);
    if (input.name.startsWith('posthog.')) {
      await this.assertIntegrationUse(input.auth, 'posthog');
    }
    if (input.name.startsWith('notion.')) {
      await this.assertIntegrationUse(input.auth, 'notion');
    }
    if (input.name.startsWith('gmail.')) {
      await this.assertIntegrationUse(input.auth, 'gmail');
    }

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
        return this.ok(
          await this.memorySearch(memorySearchArgsSchema.parse(input.args), input.auth),
        );
      case 'memory.get_bundle':
        return this.ok(
          await this.memoryGetBundle(memoryBundleArgsSchema.parse(input.args), input.auth),
        );
      case 'memory.list': {
        const args = memoryListArgsSchema.parse(input.args);
        return this.ok(
          args.query === undefined
            ? await this.memoryList(input.auth)
            : await this.memorySearchByMeaning(
                args.query,
                args.limit ?? MEMORY_LIST_SEARCH_DEFAULT_LIMIT,
                input.auth,
              ),
        );
      }
      case 'memory.read':
        return this.memoryRead(memoryNameArgsSchema.parse(input.args), input.auth);
      case 'memory.write':
        return this.memoryWrite(memoryWriteArgsSchema.parse(input.args), input.auth);
      case 'memory.delete':
        return this.ok(await this.memoryDelete(memoryNameArgsSchema.parse(input.args), input.auth));
      case 'notify.user':
        return this.notifyUser(input.args, input.auth);
      case 'meeting.list_recent':
        return this.ok(
          await this.meetingListRecent(meetingListRecentArgsSchema.parse(input.args), input.auth),
        );
      case 'meeting.get':
        return this.ok(await this.meetingGet(meetingGetArgsSchema.parse(input.args), input.auth));
      case 'meeting.get_transcript':
        return this.ok(
          await this.meetingGetTranscript(
            meetingGetTranscriptArgsSchema.parse(input.args),
            input.auth,
          ),
        );
      case 'meeting.delete':
        return this.ok(
          await this.meetingDelete(meetingDeleteArgsSchema.parse(input.args), input.auth),
        );
      case 'jira.search_tasks':
        return this.ok(
          await this.jiraSearchTasks(jiraSearchArgsSchema.parse(input.args), input.auth),
        );
      case 'jira.get_task':
        return this.ok(await this.jiraGetTask(jiraGetTaskArgsSchema.parse(input.args), input.auth));
      case 'slack.search_threads':
        return this.ok(
          await this.slackSearchThreads(slackSearchThreadsArgsSchema.parse(input.args), input.auth),
        );
      case 'slack.list_suggestions':
        return this.ok(
          await this.slackListSuggestions(
            slackListSuggestionsArgsSchema.parse(input.args),
            input.auth,
          ),
        );
      case 'calendar.list_events':
        return this.ok(
          await this.calendarListEvents(calendarListEventsArgsSchema.parse(input.args), input.auth),
        );
      case 'calendar.create_event':
        return this.ok(
          await this.calendarCreateEvent(
            calendarCreateEventArgsSchema.parse(input.args),
            input.auth,
          ),
        );
      case 'calendar.update_event':
        return this.ok(
          await this.calendarUpdateEvent(
            calendarUpdateEventArgsSchema.parse(input.args),
            input.auth,
          ),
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
          await this.vercelGetDeployment(
            vercelGetDeploymentArgsSchema.parse(input.args),
            input.auth,
          ),
        );
      case 'github.list_repositories':
        return this.ok(
          await this.githubListRepositories(
            githubListRepositoriesArgsSchema.parse(input.args),
            input.auth,
          ),
        );
      case 'github.search_issues':
        return this.ok(
          await this.githubSearchIssues(githubSearchIssuesArgsSchema.parse(input.args), input.auth),
        );
      case 'github.get_issue':
        return this.ok(
          await this.githubGetIssue(githubGetIssueArgsSchema.parse(input.args), input.auth),
        );
      case 'github.search_pull_requests':
        return this.ok(
          await this.githubSearchPullRequests(
            githubSearchPullRequestsArgsSchema.parse(input.args),
            input.auth,
          ),
        );
      case 'github.get_pull_request':
        return this.ok(
          await this.githubGetPullRequest(
            githubGetPullRequestArgsSchema.parse(input.args),
            input.auth,
          ),
        );
      case 'github.get_file':
        return this.ok(
          await this.githubGetFile(githubGetFileArgsSchema.parse(input.args), input.auth),
        );
      case 'github.list_workflow_runs':
        return this.ok(
          await this.githubListWorkflowRuns(
            githubListWorkflowRunsArgsSchema.parse(input.args),
            input.auth,
          ),
        );
      case 'github.propose_action':
        return this.ok(
          await this.githubProposeAction(
            githubProposeActionArgsSchema.parse(input.args),
            input.auth,
          ),
        );
      case 'posthog.list_projects':
        posthogEmptyArgsSchema.parse(input.args);
        return this.callPosthogTool(async () => ({
          projects: await this.posthog.getProjects(input.auth.organizationId),
        }));
      case 'posthog.project_status': {
        const args = posthogProjectArgsSchema.parse(input.args);
        return this.callPosthogTool(() =>
          this.posthog.callAllowedTool(
            input.auth.organizationId,
            'project-get',
            {},
            { projectId: args.projectId },
          ),
        );
      }
      case 'posthog.list_dashboards': {
        const args = posthogListArgsSchema.parse(input.args);
        return this.callPosthogTool(() =>
          this.posthog.callAllowedTool(
            input.auth.organizationId,
            'dashboards-get-all',
            { limit: args.limit },
            { projectId: args.projectId },
          ),
        );
      }
      case 'posthog.get_dashboard': {
        const args = posthogGetDashboardArgsSchema.parse(input.args);
        return this.callPosthogTool(() =>
          this.posthog.callAllowedTool(
            input.auth.organizationId,
            'dashboard-get',
            { id: args.dashboardId },
            { projectId: args.projectId },
          ),
        );
      }
      case 'posthog.list_insights': {
        const args = posthogListArgsSchema.parse(input.args);
        return this.callPosthogTool(() =>
          this.posthog.callAllowedTool(
            input.auth.organizationId,
            'insights-list',
            { limit: args.limit },
            { projectId: args.projectId },
          ),
        );
      }
      case 'posthog.get_insight': {
        const args = posthogGetInsightArgsSchema.parse(input.args);
        return this.callPosthogTool(() =>
          this.posthog.callAllowedTool(
            input.auth.organizationId,
            'insight-get',
            { id: args.insightId },
            { projectId: args.projectId },
          ),
        );
      }
      case 'posthog.ask_analytics': {
        const args = posthogAskAnalyticsArgsSchema.parse(input.args);
        return this.callPosthogTool(() =>
          this.posthog.callAllowedTool(
            input.auth.organizationId,
            'query-generate-hogql-from-question',
            { question: args.question },
            { projectId: args.projectId },
          ),
        );
      }
      case 'posthog.validate_query': {
        const args = posthogValidateQueryArgsSchema.parse(input.args);
        return this.callPosthogTool(() =>
          this.posthog.callAllowedTool(
            input.auth.organizationId,
            'query-validate',
            { query: args.query },
            { projectId: args.projectId },
          ),
        );
      }
      case 'posthog.run_query': {
        const args = posthogRunQueryArgsSchema.parse(input.args);
        return this.callPosthogTool(() =>
          this.posthog.callAllowedTool(
            input.auth.organizationId,
            'query-run',
            { query: args.query },
            { projectId: args.projectId },
          ),
        );
      }
      case 'posthog.list_errors': {
        const args = posthogListArgsSchema.parse(input.args);
        return this.callPosthogTool(() =>
          this.posthog.callAllowedTool(
            input.auth.organizationId,
            'error-tracking-issues-list',
            { limit: args.limit },
            { projectId: args.projectId },
          ),
        );
      }
      case 'posthog.get_error': {
        const args = posthogErrorArgsSchema.parse(input.args);
        return this.callPosthogTool(() =>
          this.posthog.callAllowedTool(
            input.auth.organizationId,
            'error-tracking-issues-retrieve',
            { id: args.issueId },
            { projectId: args.projectId },
          ),
        );
      }
      case 'posthog.web_analytics_digest': {
        const args = posthogWebAnalyticsDigestArgsSchema.parse(input.args);
        return this.callPosthogTool(() =>
          this.posthog.callAllowedTool(
            input.auth.organizationId,
            'web-analytics-weekly-digest',
            {},
            { projectId: args.projectId },
          ),
        );
      }
      case 'posthog.llm_cost_summary': {
        const args = posthogLlmCostArgsSchema.parse(input.args);
        return this.callPosthogTool(() =>
          this.posthog.callAllowedTool(
            input.auth.organizationId,
            'get-llm-total-costs-for-project',
            { days: args.days },
            { projectId: args.projectId },
          ),
        );
      }
      case 'posthog.search_docs':
        return this.callPosthogTool(() =>
          this.posthog.callAllowedTool(
            input.auth.organizationId,
            'docs-search',
            posthogDocsSearchArgsSchema.parse(input.args),
          ),
        );
      case 'notion.search':
        return this.callNotionTool(input.auth, (userId) =>
          this.notionApi.search(userId, notionSearchArgsSchema.parse(input.args)),
        );
      case 'notion.get_page':
        return this.callNotionTool(input.auth, (userId) =>
          this.notionApi.getPage(userId, notionGetPageArgsSchema.parse(input.args)),
        );
      case 'notion.get_data_source':
        return this.callNotionTool(input.auth, (userId) =>
          this.notionApi.getDataSource(userId, notionDataSourceRefSchema.parse(input.args)),
        );
      case 'notion.query_data_source':
        return this.callNotionTool(input.auth, (userId) =>
          this.notionApi.queryDataSource(userId, notionQueryDataSourceArgsSchema.parse(input.args)),
        );
      case 'notion.create_page':
        return this.callNotionTool(input.auth, (userId) =>
          this.notionApi.createPage(userId, notionCreatePageArgsSchema.parse(input.args)),
        );
      case 'notion.append_to_page':
        return this.callNotionTool(input.auth, (userId) =>
          this.notionApi.appendToPage(userId, notionAppendToPageArgsSchema.parse(input.args)),
        );
      case 'notion.update_page_properties':
        return this.callNotionTool(input.auth, (userId) =>
          this.notionApi.updatePageProperties(
            userId,
            notionUpdatePagePropertiesArgsSchema.parse(input.args),
          ),
        );
      case 'gmail.get_profile':
        gmailEmptyArgsSchema.parse(input.args);
        return this.callGmailTool(input.auth, (userId) =>
          this.gmailOAuth.getProfileForAgent(userId),
        );
      case 'gmail.list_labels':
        gmailEmptyArgsSchema.parse(input.args);
        return this.callGmailTool(input.auth, (userId) =>
          this.gmailOAuth.listLabelsForAgent(userId),
        );
      case 'gmail.search_messages':
        return this.callGmailTool(input.auth, (userId) =>
          this.gmailOAuth.searchMessagesForAgent(
            userId,
            gmailSearchMessagesArgsSchema.parse(input.args),
          ),
        );
      case 'gmail.get_message':
        return this.callGmailTool(input.auth, (userId) =>
          this.gmailOAuth.getMessageForAgent(
            userId,
            gmailGetMessageArgsSchema.parse(input.args).messageId,
          ),
        );
      case 'gmail.get_thread':
        return this.callGmailTool(input.auth, (userId) =>
          this.gmailOAuth.getThreadForAgent(
            userId,
            gmailGetThreadArgsSchema.parse(input.args).threadId,
          ),
        );
      case 'gmail.get_attachment': {
        const args = gmailGetAttachmentArgsSchema.parse(input.args);
        return this.callGmailTool(input.auth, (userId) =>
          this.gmailOAuth.getAttachmentForAgent(
            userId,
            args.messageId,
            args.attachmentId,
            args.maxBytes,
          ),
        );
      }
      case 'memory.propose_write':
        return this.ok(
          await this.memoryProposeWrite(memoryProposeWriteArgsSchema.parse(input.args), input.auth),
        );
      case 'coding.propose_implementation':
        return this.ok(
          await this.codingProposeImplementation(
            codingProposeImplementationArgsSchema.parse(input.args),
            input.auth,
          ),
        );
      case 'integration.propose_action':
        return this.ok(
          await this.integrationProposeAction(
            integrationProposeActionArgsSchema.parse(input.args),
            input.auth,
          ),
        );
      case 'meeting.propose_task_from_meeting':
        return this.ok(
          await this.meetingProposeTaskFromMeeting(
            meetingProposeTaskArgsSchema.parse(input.args),
            input.auth,
          ),
        );
      default:
        return (
          (await this.callConnectorTool(input)) ??
          this.fail('MCP_TOOL_NOT_FOUND', `Tool ${input.name} not found.`)
        );
    }
  }

  /**
   * Proxies `<provider>.<tool>` to the user's remote MCP connector. Returns
   * null when the name does not belong to a connector provider.
   */
  private async callConnectorTool(input: {
    name: string;
    args: Record<string, unknown>;
    auth: McpAuthContext;
  }): Promise<Record<string, unknown> | null> {
    const target = this.connectorTools.resolveName(input.name);
    if (!target) return null;
    const { provider, upstreamName } = target;

    if (!input.auth.scopes.includes(provider.readScope)) {
      throw new McpScopeError(provider.readScope, input.name);
    }

    try {
      const tool = await this.connectorTools.findTool(input.auth.userId, provider, upstreamName);
      if (!tool) return this.fail('MCP_TOOL_NOT_FOUND', `Tool ${input.name} not found.`);
      if (!tool.readOnly && !input.auth.scopes.includes(provider.writeScope)) {
        throw new McpScopeError(provider.writeScope, input.name);
      }
      return await this.connectorTools.callTool(
        input.auth.userId,
        provider,
        upstreamName,
        input.args,
      );
    } catch (error) {
      if (error instanceof McpConnectorNotConnectedError) {
        return this.connectorNotConnected(provider, error.reason);
      }
      if (error instanceof RemoteMcpTimeoutError) {
        this.logger.warn(
          `${provider.displayName} MCP tool ${upstreamName} failed: ${error.message}`,
        );
        return this.fail(
          'MCP_UPSTREAM_ERROR',
          `${provider.displayName} took too long to respond. Try again in a moment.`,
          { integrationType: `mcp_${provider.id}`, retryable: true },
        );
      }
      if (error instanceof RemoteMcpResponseTooLargeError) {
        this.logger.warn(
          `${provider.displayName} MCP tool ${upstreamName} failed: ${error.message}`,
        );
        return this.fail(
          'MCP_UPSTREAM_ERROR',
          `${provider.displayName}'s response was too large.`,
          { integrationType: `mcp_${provider.id}` },
        );
      }
      if (error instanceof McpConnectorUnavailableError || error instanceof RemoteMcpUrlError) {
        this.logger.warn(
          `${provider.displayName} MCP tool ${upstreamName} failed: ${error.message}`,
        );
        return this.fail(
          'MCP_UPSTREAM_ERROR',
          `${provider.displayName} is not reachable right now. Try again in a moment.`,
          { integrationType: `mcp_${provider.id}`, retryable: true },
        );
      }
      if (error instanceof RemoteMcpHttpError || error instanceof RemoteMcpRpcError) {
        this.logger.warn(
          `${provider.displayName} MCP tool ${upstreamName} failed: ${error.message}`,
        );
        return this.fail(
          'MCP_UPSTREAM_ERROR',
          `${provider.displayName} could not run ${upstreamName}.`,
          {
            integrationType: `mcp_${provider.id}`,
            upstreamMessage: error.message.slice(0, 500),
          },
        );
      }
      throw error;
    }
  }

  private connectorNotConnected(
    provider: McpConnectorProviderDefinition,
    reason: 'not_connected' | 'reconnect_required',
  ): Record<string, unknown> {
    const name = provider.displayName;
    const reconnect = reason === 'reconnect_required';
    return this.fail(
      reconnect ? 'MCP_RECONNECT_REQUIRED' : 'MCP_NOT_CONNECTED',
      reconnect ? `Reconnect ${name} to continue.` : `${name} is not connected.`,
      {
        type: 'connect_prompt',
        notConnected: true,
        integrationType: `mcp_${provider.id}`,
        integrationName: name,
        reason,
        requiredAction: reconnect ? 'reconnect' : 'connect',
        scope: provider.readScope,
        message: reconnect
          ? `I can help with that, but ${name} needs to be reconnected. Reconnect it and I'll continue.`
          : `I can help with that, but ${name} isn't connected yet. Connect it and I'll continue.`,
      },
    );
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
          uri: RESOURCE_URIS.capabilities,
          name: 'Collabute MCP Capabilities',
          description: 'High-level MCP capabilities, scopes, and workflow pointers.',
          mimeType: 'application/json',
        },
        {
          uri: RESOURCE_URIS.playbooks,
          name: 'Collabute MCP Playbooks',
          description: 'Suggested tool-call sequences for common user intents.',
          mimeType: 'application/json',
        },
        {
          uri: RESOURCE_URIS.toolGuidance,
          name: 'Collabute MCP Tool Guidance',
          description: 'Per-tool usage guidance, scope requirements, and example args.',
          mimeType: 'application/json',
        },
      ],
    };
  }

  listResourceTemplates(): { resourceTemplates: McpResourceTemplateDefinition[] } {
    return { resourceTemplates: RESOURCE_TEMPLATES };
  }

  readResource(uri: string): Record<string, unknown> {
    if (uri === RESOURCE_URIS.capabilities) {
      const toolGuidanceUri = RESOURCE_URIS.toolGuidance;
      const playbookUri = RESOURCE_URIS.playbooks;
      return {
        contents: [
          {
            uri,
            mimeType: 'application/json',
            text: JSON.stringify(
              {
                version: 'v1-guided',
                authModel: 'oauth2-bearer',
                defaultWorkflow: 'meeting-to-task',
                tools: this.listTools().tools.map((t) => t.name),
                toolScopes: TOOL_SCOPE_REQUIREMENTS,
                resources: [RESOURCE_URIS.capabilities, playbookUri, toolGuidanceUri],
                resourceTemplates: RESOURCE_TEMPLATES.map((template) => template.uriTemplate),
                prompts: ['collabute.default'],
                guidance: {
                  playbooks: playbookUri,
                  toolGuidance: toolGuidanceUri,
                  hint: 'When user asks to derive tasks from meetings, use meeting.list_recent -> meeting.get -> meeting.propose_task_from_meeting.',
                },
              },
              null,
              2,
            ),
          },
        ],
      };
    }

    if (uri === RESOURCE_URIS.playbooks) {
      return {
        contents: [
          {
            uri,
            mimeType: 'application/json',
            text: JSON.stringify(
              {
                workflows: PLAYBOOKS,
              },
              null,
              2,
            ),
          },
        ],
      };
    }

    if (uri === RESOURCE_URIS.toolGuidance) {
      return {
        contents: [
          {
            uri,
            mimeType: 'application/json',
            text: JSON.stringify(
              {
                tools: this.buildToolGuidance(),
              },
              null,
              2,
            ),
          },
        ],
      };
    }

    if (uri.startsWith('collabute://playbooks/')) {
      const workflow = uri.slice('collabute://playbooks/'.length).trim();
      const playbook = PLAYBOOKS[workflow];
      if (!playbook) {
        return this.fail(
          'MCP_RESOURCE_NOT_FOUND',
          `Playbook ${workflow} not found. Read ${RESOURCE_URIS.playbooks} for available keys.`,
        );
      }

      return {
        contents: [
          {
            uri,
            mimeType: 'application/json',
            text: JSON.stringify({ workflow, ...playbook }, null, 2),
          },
        ],
      };
    }

    if (uri.startsWith('collabute://tool-guidance/')) {
      const toolName = decodeURIComponent(uri.slice('collabute://tool-guidance/'.length).trim());
      const tool = this.buildToolGuidance()[toolName];
      if (!tool) {
        return this.fail(
          'MCP_RESOURCE_NOT_FOUND',
          `Tool guidance for ${toolName} not found. Read ${RESOURCE_URIS.toolGuidance} for supported tools.`,
        );
      }

      return {
        contents: [
          {
            uri,
            mimeType: 'application/json',
            text: JSON.stringify({ toolName, ...tool }, null, 2),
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
          description: 'Default guidance for when to use Collabute MCP in external AI assistants.',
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
              text: 'Use Collabute MCP when requests are organization-specific, require recent org state, or need meeting/Slack/Linear/Vercel context. For requests like "recent meetings then create a task", follow: meeting.list_recent -> meeting.get -> meeting.propose_task_from_meeting. Use meeting.get_transcript only when full transcript text is explicitly requested.',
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

  private buildToolGuidance(): Record<string, Record<string, unknown>> {
    return {
      'meeting.list_recent': {
        scope: 'meeting:read',
        whenToUse:
          'First step for any recent-meeting request. Deterministic discovery avoids missing meetings.',
        avoidWhen: 'Do not use for full transcript text requests.',
        exampleArgs: {
          limit: 10,
          statuses: ['IN_PROGRESS', 'PROCESSING', 'TRANSCRIPT_READY', 'COMPLETED'],
        },
      },
      'meeting.get': {
        scope: 'meeting:read',
        whenToUse:
          'After selecting a meeting, gather summary plus ranked memory/transcript evidence for grounded outputs.',
        avoidWhen: 'Do not use for paginated full transcript export.',
        exampleArgs: { meetingId: 'mtg_x', query: 'action items and owners', evidenceLimit: 12 },
      },
      'meeting.get_transcript': {
        scope: 'meeting:read',
        whenToUse: 'Only when user explicitly asks for full transcript text.',
        avoidWhen: 'Avoid as default context source due payload size and privacy minimization.',
        exampleArgs: { meetingId: 'mtg_x', offset: 0, limit: 200 },
      },
      'meeting.delete': {
        scope: 'meeting:write',
        whenToUse:
          'Only after the user explicitly requests permanent deletion of a specific meeting.',
        avoidWhen:
          'Do not infer consent from general cleanup language; resolve an exact meeting first.',
        exampleArgs: { meetingId: 'mtg_x' },
      },
      'meeting.propose_task_from_meeting': {
        scope: 'write:propose',
        whenToUse:
          'Create safe task proposals from meeting evidence; include sourceSnippetIds when available.',
        avoidWhen: 'Do not treat as direct external task mutation.',
        exampleArgs: {
          meetingId: 'mtg_x',
          title: 'Finalize launch checklist',
          sourceSnippetIds: ['seg_22', 'seg_24'],
        },
      },
      'memory.search': {
        scope: 'memory:read',
        whenToUse: 'Broad contextual retrieval across organization memory.',
        avoidWhen: 'Not deterministic for strict recency lists.',
        exampleArgs: { query: 'recent decisions about launch', topK: 10 },
      },
      'memory.get_bundle': {
        scope: 'memory:read',
        whenToUse: 'Build compact context package tuned for specific intent before final response.',
        avoidWhen: 'Avoid as first discovery step when exact objects are needed.',
        exampleArgs: { intentType: 'summary', tokenBudget: 2000 },
      },
      'memory.list': {
        scope: 'memory:read',
        whenToUse:
          'See what Flow already remembers about the user before writing a new memory, or pass query to find what is remembered about a topic.',
        avoidWhen: 'Not for organization knowledge; use memory.search.',
        exampleArgs: {},
      },
      'memory.read': {
        scope: 'memory:read',
        whenToUse: 'Load the full text of a memory listed in memory.list.',
        exampleArgs: { name: 'prefers-morning-meetings' },
      },
      'memory.write': {
        scope: 'memory:write',
        whenToUse:
          'The user states a durable fact, preference or decision, or asks Flow to remember something.',
        avoidWhen: 'Do not save one-off requests, secrets or credentials.',
        exampleArgs: {
          name: 'prefers-morning-meetings',
          title: 'Prefers morning meetings',
          description: 'Schedule meetings before noon when possible',
          type: 'preference',
          body: 'Prefers meetings before noon; afternoons are for focused work.',
        },
      },
      'memory.delete': {
        scope: 'memory:write',
        whenToUse: 'The user asks Flow to forget something, or a memory is wrong.',
        exampleArgs: { name: 'prefers-morning-meetings' },
      },
      'notify.user': {
        scope: 'notify:write',
        whenToUse:
          'Tell the user something worth their attention: a long task finished, needs their input, or failed.',
        avoidWhen: 'Do not send progress chatter; at most 30 messages per hour per user.',
        exampleArgs: {
          title: 'Refactor finished: 12 files changed',
          body: 'Tests pass. The PR is ready for review.',
          actionUrl: 'https://github.com/acme/app/pull/42',
          priority: 'normal',
        },
      },
      'slack.search_threads': {
        scope: 'slack:read',
        whenToUse: 'Find conversation context and decisions in Slack threads.',
        exampleArgs: { query: 'incident rollback', limit: 20 },
      },
      'slack.list_suggestions': {
        scope: 'slack:read',
        whenToUse: 'Review generated suggestions for follow-up messaging.',
        exampleArgs: { status: 'PENDING', limit: 20 },
      },
      'vercel.list_projects': {
        scope: 'vercel:read',
        whenToUse: 'Enumerate available Vercel projects for selection.',
        exampleArgs: { limit: 20 },
      },
      'vercel.list_deployments': {
        scope: 'vercel:read',
        whenToUse: 'Inspect deployment timeline and states for release/incident analysis.',
        exampleArgs: { projectId: 'prj_x', state: 'ERROR', limit: 20 },
      },
      'vercel.get_deployment': {
        scope: 'vercel:read',
        whenToUse: 'Inspect one deployment in depth when id is known.',
        exampleArgs: { deploymentId: 'dpl_x' },
      },
      'memory.propose_write': {
        scope: 'write:propose',
        whenToUse: 'Propose a memory write safely for review/approval.',
        exampleArgs: { type: 'decision', content: 'Use feature flag for rollout' },
      },
      'coding.propose_implementation': {
        scope: 'write:propose',
        whenToUse: `Propose a ${CODING_AGENT_NAMES} implementation. Omit taskId to create a task from title/prompt first.`,
        exampleArgs: {
          title: 'Add typecheck',
          prompt: 'Add a typecheck command',
          provider: 'cursor',
        },
      },
      'integration.propose_action': {
        scope: 'write:propose',
        whenToUse: 'Propose external integration actions without direct mutation.',
        exampleArgs: {
          provider: 'linear',
          actionType: 'linear:create_task',
          payload: { title: 'Follow up' },
        },
      },
      'system.ping': {
        scope: 'none',
        whenToUse: 'Connectivity and tenant-resolution smoke checks.',
        exampleArgs: {},
      },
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

  /**
   * The token user's memory index. Memories are never shared across users;
   * each tool sees the memories of the token's org and those with no org.
   */
  private async memoryList(auth: McpAuthContext): Promise<Record<string, unknown>> {
    const index = await this.userMemory.getIndex(auth.userId, auth.organizationId);
    return {
      total: index.total,
      truncated: index.truncated,
      index: index.text,
      memories: index.entries,
    };
  }

  /**
   * The token user's memories closest in meaning to `query`, best first
   * (keyword search when embeddings are unavailable), scoped like memoryList.
   * Searching doesn't mark the memories as used.
   */
  private async memorySearchByMeaning(
    query: string,
    limit: number,
    auth: McpAuthContext,
  ): Promise<Record<string, unknown>> {
    const { mode, results } = await this.userMemory.search({
      userId: auth.userId,
      organizationId: auth.organizationId,
      query,
      limit,
    });
    return {
      query,
      mode,
      memories: results.map(({ name, description, type, score, match }) => ({
        name,
        description,
        type,
        score,
        match,
      })),
    };
  }

  private async memoryRead(
    args: z.infer<typeof memoryNameArgsSchema>,
    auth: McpAuthContext,
  ): Promise<Record<string, unknown>> {
    const memory = await this.userMemory.read(auth.userId, auth.organizationId, args.name);
    if (!memory) {
      return this.fail('MCP_NOT_FOUND', `No memory named ${args.name}.`);
    }
    return this.ok({ memory });
  }

  private async memoryWrite(
    args: z.infer<typeof memoryWriteArgsSchema>,
    auth: McpAuthContext,
  ): Promise<Record<string, unknown>> {
    try {
      const { entry, created } = await this.userMemory.write(
        auth.userId,
        auth.organizationId,
        args,
      );
      return this.ok({ created, memory: entry });
    } catch (error) {
      if (error instanceof UserMemoryNameConflictError) {
        return this.fail('MCP_CONFLICT', error.message);
      }
      throw error;
    }
  }

  private async memoryDelete(
    args: z.infer<typeof memoryNameArgsSchema>,
    auth: McpAuthContext,
  ): Promise<Record<string, unknown>> {
    const deleted = await this.userMemory.delete(auth.userId, auth.organizationId, args.name);
    return { name: args.name, deleted };
  }

  private async notifyUser(
    rawArgs: Record<string, unknown>,
    auth: McpAuthContext,
  ): Promise<Record<string, unknown>> {
    const parsed = notifyUserArgsSchema.safeParse(rawArgs);
    if (!parsed.success) {
      return this.fail('MCP_INVALID_ARGUMENTS', 'Invalid notify.user arguments.', {
        issues: parsed.error.issues.map((issue) => ({
          path: issue.path.join('.'),
          message: issue.message,
        })),
      });
    }

    const result = await this.agentMessages.send({
      ...parsed.data,
      userId: auth.userId,
      organizationId: auth.organizationId,
      agent: await this.resolveNotifyingAgent(auth),
    });

    switch (result.status) {
      case 'rate_limited':
        return this.fail(
          'MCP_RATE_LIMITED',
          `notify.user is limited to ${result.limit} messages per hour per user. Retry after ${result.retryAfterSeconds}s.`,
          { retryAfterSeconds: result.retryAfterSeconds },
        );
      case 'skipped':
        return this.ok({
          delivered: false,
          reason:
            result.reason === 'delivery_mode_off'
              ? 'The user has turned off agent messages.'
              : 'The user or workspace no longer exists.',
        });
      case 'queued':
        return this.ok({ delivered: false, queued: true, reason: 'Batched into the user digest.' });
      case 'delivered':
        return this.ok({ delivered: true, notificationId: result.notification.id });
    }
  }

  /**
   * Who sends a notify.user message comes from the authenticated token alone
   * (an API key's name, or the OAuth client's registered name), never from
   * tool input, so an agent cannot sign its message as Flow.
   */
  private async resolveNotifyingAgent(
    auth: McpAuthContext,
  ): Promise<{ id: string; label: string }> {
    let name: string | null | undefined;
    if (auth.tokenId.startsWith('pat_')) {
      const [row] = await this.drizzle.db
        .select({ name: agentAccessTokens.name })
        .from(agentAccessTokens)
        .where(
          and(
            eq(agentAccessTokens.id, auth.tokenId.slice('pat_'.length)),
            eq(agentAccessTokens.userId, auth.userId),
          ),
        )
        .limit(1);
      name = row?.name;
    } else if (auth.tokenId.startsWith('oauth_')) {
      const [row] = await this.drizzle.db
        .select({ clientName: mcpOauthGrants.clientName })
        .from(mcpOauthAccessTokens)
        .innerJoin(mcpOauthGrants, eq(mcpOauthGrants.id, mcpOauthAccessTokens.grantId))
        .where(eq(mcpOauthAccessTokens.id, auth.tokenId.slice('oauth_'.length)))
        .limit(1);
      name = row?.clientName;
    }

    // Normalised, and replaced when it names Flow or Collabute (look-alikes included).
    const label = resolveAgentLabel(name, auth.clientId);
    return { id: (auth.clientId ?? auth.tokenId).slice(0, 200), label };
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

  private async meetingListRecent(
    args: z.infer<typeof meetingListRecentArgsSchema>,
    auth: McpAuthContext,
  ): Promise<Record<string, unknown>> {
    await this.assertMeetingRead(auth);

    const statuses = args.statuses?.length ? args.statuses : defaultRecentMeetingStatuses;
    const conditions = [this.buildMeetingAccessCondition(auth), inArray(meetings.status, statuses)];

    if (args.since) {
      conditions.push(gt(meetings.createdAt, new Date(args.since)));
    }

    const rows = await this.drizzle.db
      .select()
      .from(meetings)
      .where(and(...conditions))
      .orderBy(desc(meetings.actualEnd), desc(meetings.scheduledStart), desc(meetings.createdAt))
      .limit(args.limit);

    const meetingIds = rows.map((meeting) => meeting.id);
    if (!meetingIds.length) {
      return { count: 0, items: [] };
    }

    const participants = await this.drizzle.db
      .select({ meetingId: meetingParticipants.meetingId })
      .from(meetingParticipants)
      .where(inArray(meetingParticipants.meetingId, meetingIds));

    const participantCountByMeeting = new Map<string, number>();
    for (const participant of participants) {
      participantCountByMeeting.set(
        participant.meetingId,
        (participantCountByMeeting.get(participant.meetingId) ?? 0) + 1,
      );
    }

    const transcriptionRows = await this.drizzle.db
      .select({ id: transcriptions.id, meetingId: transcriptions.meetingId })
      .from(transcriptions)
      .where(inArray(transcriptions.meetingId, meetingIds));
    const transcriptionByMeetingId = new Map(transcriptionRows.map((row) => [row.meetingId, row]));

    const transcriptionIds = transcriptionRows.map((row) => row.id);
    const summaryTranscriptionIds = new Set<string>();
    if (transcriptionIds.length > 0) {
      const summaryRows = await this.drizzle.db
        .select({ transcriptionId: meetingSummaries.transcriptionId })
        .from(meetingSummaries)
        .where(inArray(meetingSummaries.transcriptionId, transcriptionIds));
      for (const row of summaryRows) {
        summaryTranscriptionIds.add(row.transcriptionId);
      }
    }

    return {
      count: rows.length,
      items: rows.map((meeting) => {
        const transcription = transcriptionByMeetingId.get(meeting.id);
        return {
          meetingId: meeting.id,
          title: meeting.title,
          status: meeting.status,
          scheduledStart: meeting.scheduledStart,
          actualEnd: meeting.actualEnd,
          participantCount: participantCountByMeeting.get(meeting.id) ?? 0,
          hasTranscript: Boolean(transcription),
          hasSummary: Boolean(transcription && summaryTranscriptionIds.has(transcription.id)),
          qualityScore: meeting.qualityScore,
        };
      }),
    };
  }

  private async meetingGet(
    args: z.infer<typeof meetingGetArgsSchema>,
    auth: McpAuthContext,
  ): Promise<Record<string, unknown>> {
    await this.assertMeetingRead(auth);

    const [meeting] = await this.drizzle.db
      .select()
      .from(meetings)
      .where(and(eq(meetings.id, args.meetingId), this.buildMeetingAccessCondition(auth)))
      .limit(1);

    if (!meeting) {
      return this.fail('MCP_NOT_FOUND', `Meeting ${args.meetingId} not found.`);
    }

    const [participantTotal] = await this.drizzle.db
      .select({ count: count() })
      .from(meetingParticipants)
      .where(eq(meetingParticipants.meetingId, meeting.id));
    const participantCount = Number(participantTotal?.count ?? 0);

    const [transcription] = await this.drizzle.db
      .select({
        id: transcriptions.id,
        meetingId: transcriptions.meetingId,
      })
      .from(transcriptions)
      .where(eq(transcriptions.meetingId, meeting.id))
      .limit(1);

    const [summary] = transcription
      ? await this.drizzle.db
          .select({
            summary: meetingSummaries.summary,
            topics: meetingSummaries.topics,
          })
          .from(meetingSummaries)
          .where(eq(meetingSummaries.transcriptionId, transcription.id))
          .limit(1)
      : [undefined];

    const requestUser = await this.buildRequestUser(auth);
    const retrievalQuery = args.query ?? meeting.title ?? 'meeting context';
    let memory: Awaited<ReturnType<RetrievalService['search']>> | null = null;
    try {
      memory = await this.retrievalService.search({
        requestId: `mcp_${Date.now()}`,
        user: requestUser,
        organizationId: auth.organizationId,
        request: {
          query: retrievalQuery,
          contextScope: 'meeting',
          meetingId: meeting.id,
          topK: args.evidenceLimit,
          includeGraph: true,
        },
      });
    } catch (error) {
      const reason = error instanceof Error ? error.message : 'unknown retrieval error';
      this.logger.warn(`MCP meeting.get memory retrieval unavailable for ${meeting.id}: ${reason}`);
    }

    const queryTerms = this.tokenizeQuery(args.query ?? '');
    const snippetCandidates = transcription
      ? await this.drizzle.db
          .select({
            id: transcriptionSegments.id,
            text: transcriptionSegments.text,
            startTime: transcriptionSegments.startTime,
            endTime: transcriptionSegments.endTime,
            speakerLabel: transcriptionSegments.speakerLabel,
            confidence: transcriptionSegments.confidence,
          })
          .from(transcriptionSegments)
          .where(eq(transcriptionSegments.transcriptionId, transcription.id))
          .orderBy(asc(transcriptionSegments.startTime))
          .limit(600)
      : [];

    const rankedSnippets = snippetCandidates
      .map((segment) => ({
        ...segment,
        score:
          queryTerms.length > 0
            ? this.lexicalScore(queryTerms, segment.text)
            : Number(segment.confidence ?? 0),
      }))
      .sort((a, b) => {
        if (queryTerms.length === 0) {
          return Number(a.startTime) - Number(b.startTime);
        }
        if (b.score === a.score) {
          return Number(a.startTime) - Number(b.startTime);
        }
        return b.score - a.score;
      })
      .slice(0, args.transcriptSnippetLimit);

    const topics = Array.isArray(summary?.topics)
      ? summary.topics
          .map((topic) => ({
            id:
              topic && typeof topic === 'object' && 'id' in topic && typeof topic.id === 'string'
                ? topic.id
                : '',
            name:
              topic &&
              typeof topic === 'object' &&
              'name' in topic &&
              typeof topic.name === 'string'
                ? topic.name
                : '',
            description:
              topic &&
              typeof topic === 'object' &&
              'description' in topic &&
              typeof topic.description === 'string'
                ? topic.description
                : '',
          }))
          .filter((topic) => topic.id || topic.name || topic.description)
      : [];

    return {
      meeting: {
        meetingId: meeting.id,
        title: meeting.title,
        status: meeting.status,
        scheduledStart: meeting.scheduledStart,
        scheduledEnd: meeting.scheduledEnd,
        actualStart: meeting.actualStart,
        actualEnd: meeting.actualEnd,
        participantCount,
        hasTranscript: Boolean(transcription),
        hasSummary: Boolean(summary),
        qualityScore: meeting.qualityScore,
      },
      summary: {
        text: summary?.summary ?? null,
        topics,
      },
      evidence: {
        memoryItems:
          memory?.memory.items.slice(0, args.evidenceLimit).map((item) => ({
            id: item.id,
            type: item.type,
            text: item.textSnippet ?? item.title,
            score: item.score,
            source: item.source,
          })) ?? [],
        transcriptSnippets: rankedSnippets.map((segment) => ({
          segmentId: segment.id,
          speaker: segment.speakerLabel ?? 'Unknown speaker',
          startTime: segment.startTime,
          endTime: segment.endTime,
          text: segment.text,
          score: segment.score,
        })),
      },
      diagnostics: {
        meetingId: meeting.id,
        memoryLatencyMs: memory?.diagnostics.latencyMs ?? null,
        memoryEvidenceAvailable: Boolean(memory),
        snippetCount: rankedSnippets.length,
        transcriptPagingUsed: false,
      },
    };
  }

  private async meetingGetTranscript(
    args: z.infer<typeof meetingGetTranscriptArgsSchema>,
    auth: McpAuthContext,
  ): Promise<Record<string, unknown>> {
    await this.assertMeetingRead(auth);

    const [meeting] = await this.drizzle.db
      .select({ id: meetings.id })
      .from(meetings)
      .where(and(eq(meetings.id, args.meetingId), this.buildMeetingAccessCondition(auth)))
      .limit(1);

    if (!meeting) {
      return this.fail('MCP_NOT_FOUND', `Meeting ${args.meetingId} not found.`);
    }

    const [transcription] = await this.drizzle.db
      .select({
        id: transcriptions.id,
        wordCount: transcriptions.wordCount,
        durationSeconds: transcriptions.durationSeconds,
      })
      .from(transcriptions)
      .where(eq(transcriptions.meetingId, meeting.id))
      .limit(1);

    if (!transcription) {
      return this.fail('MCP_NOT_FOUND', `Transcript for meeting ${meeting.id} not found.`);
    }

    const [totalCountRow] = await this.drizzle.db
      .select({ count: count() })
      .from(transcriptionSegments)
      .where(eq(transcriptionSegments.transcriptionId, transcription.id));
    const totalSegments = Number(totalCountRow?.count ?? 0);

    const rows = await this.drizzle.db
      .select({
        segmentId: transcriptionSegments.id,
        speakerLabel: transcriptionSegments.speakerLabel,
        startTime: transcriptionSegments.startTime,
        endTime: transcriptionSegments.endTime,
        text: transcriptionSegments.text,
      })
      .from(transcriptionSegments)
      .where(eq(transcriptionSegments.transcriptionId, transcription.id))
      .orderBy(asc(transcriptionSegments.startTime))
      .limit(args.limit)
      .offset(args.offset);

    const nextOffset = args.offset + rows.length;
    const hasMore = nextOffset < totalSegments;

    return {
      meetingId: meeting.id,
      transcription: {
        id: transcription.id,
        wordCount: transcription.wordCount,
        durationSeconds: transcription.durationSeconds,
      },
      page: {
        offset: args.offset,
        limit: args.limit,
        nextOffset: hasMore ? nextOffset : null,
        hasMore,
        totalSegments,
      },
      segments: rows,
      diagnostics: {
        meetingId: meeting.id,
        snippetCount: rows.length,
        transcriptPagingUsed: true,
      },
    };
  }

  private async meetingDelete(
    args: z.infer<typeof meetingDeleteArgsSchema>,
    auth: McpAuthContext,
  ): Promise<Record<string, unknown>> {
    const requestUser = await this.buildRequestUser(auth);
    const role = requestUser.membership?.role as RoleValue | undefined;
    if (
      !role ||
      !this.permissions.hasPermission(
        { userId: auth.userId, organizationId: auth.organizationId, role },
        Permission.MEETING_DELETE,
      )
    ) {
      throw new ForbiddenException('You do not have permission to delete meetings');
    }

    const [meeting] = await this.drizzle.db
      .select({ id: meetings.id, title: meetings.title })
      .from(meetings)
      .where(and(eq(meetings.id, args.meetingId), this.buildMeetingAccessCondition(auth)))
      .limit(1);

    if (!meeting) {
      return this.fail('MCP_NOT_FOUND', `Meeting ${args.meetingId} not found.`);
    }

    const internalKey = this.config.get('INTERNAL_SERVICE_KEY');
    if (!internalKey) {
      throw new BadRequestException('Meeting deletion is not configured');
    }

    const path = `/meetings/${encodeURIComponent(meeting.id)}`;
    const now = Date.now();
    const permissions = this.permissions.getEffectivePermissions({
      userId: auth.userId,
      organizationId: auth.organizationId,
      role,
    });
    const internalContext = signInternalContext(
      {
        audience: 'meeting',
        method: 'DELETE',
        path,
        userId: auth.userId,
        organizationId: auth.organizationId,
        userRole: role,
        userPermissions: permissions.join(','),
        requestId: `mcp_meeting_delete_${auth.tokenId}_${now}`,
        iat: now,
        exp: now + INTERNAL_CONTEXT_TTL_MS,
      },
      internalKey,
    );
    const serviceUrl = this.config.get('MEETING_SERVICE_URL') ?? 'http://localhost:3001';
    const response = await fetch(`${serviceUrl.replace(/\/+$/, '')}${path}`, {
      method: 'DELETE',
      headers: {
        [INTERNAL_CONTEXT_HEADER]: internalContext,
      },
    });

    if (!response.ok) {
      const payload = (await response.json().catch(() => null)) as {
        message?: string | string[];
      } | null;
      const message = Array.isArray(payload?.message)
        ? payload.message.join(' ')
        : payload?.message;
      return this.fail(
        response.status === 404 ? 'MCP_NOT_FOUND' : 'MCP_DELETE_FAILED',
        message || `Meeting deletion failed (${response.status}).`,
        { meetingId: meeting.id, status: response.status },
      );
    }

    return {
      deleted: true,
      meetingId: meeting.id,
      title: meeting.title,
    };
  }

  private async meetingProposeTaskFromMeeting(
    args: z.infer<typeof meetingProposeTaskArgsSchema>,
    auth: McpAuthContext,
  ): Promise<Record<string, unknown>> {
    await this.assertMeetingRead(auth);
    await this.assertIntegrationUse(auth, 'linear');

    const [meeting] = await this.drizzle.db
      .select({ id: meetings.id })
      .from(meetings)
      .where(and(eq(meetings.id, args.meetingId), this.buildMeetingAccessCondition(auth)))
      .limit(1);

    if (!meeting) {
      return this.fail('MCP_NOT_FOUND', `Meeting ${args.meetingId} not found.`);
    }

    if (args.sourceSnippetIds?.length) {
      const [transcription] = await this.drizzle.db
        .select({ id: transcriptions.id })
        .from(transcriptions)
        .where(eq(transcriptions.meetingId, meeting.id))
        .limit(1);

      if (!transcription) {
        return this.fail(
          'MCP_NOT_FOUND',
          `Meeting ${args.meetingId} has no transcript for source snippet references.`,
        );
      }

      const validSegments = await this.drizzle.db
        .select({ id: transcriptionSegments.id })
        .from(transcriptionSegments)
        .where(
          and(
            eq(transcriptionSegments.transcriptionId, transcription.id),
            inArray(transcriptionSegments.id, args.sourceSnippetIds),
          ),
        );

      const validIds = new Set(validSegments.map((segment) => segment.id));
      const invalidIds = args.sourceSnippetIds.filter((segmentId) => !validIds.has(segmentId));
      if (invalidIds.length > 0) {
        return this.fail(
          'MCP_INVALID_ARGS',
          `sourceSnippetIds contain invalid ids for meeting ${args.meetingId}: ${invalidIds.join(', ')}`,
        );
      }
    }

    const proposal = await this.agentProposals.createFromMcp(auth, {
      provider: 'integration',
      actionType: 'linear:create_task_from_meeting',
      payload: {
        meetingId: args.meetingId,
        title: args.title,
        description: args.description,
        assigneeUserId: args.assigneeUserId,
        dueDate: args.dueDate,
        priority: args.priority,
        projectId: args.projectId,
        sourceSnippetIds: args.sourceSnippetIds ?? [],
      },
    });

    return {
      status: 'pending',
      proposalId: proposal.id,
      provider: 'linear',
      actionType: 'linear:create_task_from_meeting',
      createdAt: proposal.createdAt,
      meetingId: args.meetingId,
      snippetCount: args.sourceSnippetIds?.length ?? 0,
    };
  }

  private async jiraSearchTasks(
    args: z.infer<typeof jiraSearchArgsSchema>,
    auth: McpAuthContext,
  ): Promise<Record<string, unknown>> {
    await this.assertIntegrationUse(auth, 'jira');

    const conditions = [
      eq(externalTasks.organizationId, auth.organizationId),
      eq(externalTasks.providerType, 'JIRA'),
    ];
    if (args.status)
      conditions.push(eq(externalTasks.status, args.status as typeof externalTasks.status._.data));
    if (args.assigneeUserId) conditions.push(eq(externalTasks.assigneeUserId, args.assigneeUserId));
    if (args.query) {
      conditions.push(
        or(
          ilike(externalTasks.title, `%${args.query}%`),
          ilike(externalTasks.description, `%${args.query}%`),
        )!,
      );
    }

    const rows = await this.drizzle.db
      .select()
      .from(externalTasks)
      .where(and(...conditions))
      .orderBy(desc(externalTasks.externalUpdatedAt), desc(externalTasks.updatedAt))
      .limit(args.limit);

    return {
      provider: 'jira',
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

  private async jiraGetTask(
    args: z.infer<typeof jiraGetTaskArgsSchema>,
    auth: McpAuthContext,
  ): Promise<Record<string, unknown>> {
    await this.assertIntegrationUse(auth, 'jira');

    const [row] = await this.drizzle.db
      .select()
      .from(externalTasks)
      .where(
        and(
          eq(externalTasks.organizationId, auth.organizationId),
          eq(externalTasks.providerType, 'JIRA'),
          or(
            eq(externalTasks.externalId, args.externalTaskId),
            eq(externalTasks.externalKey, args.externalTaskId),
            eq(externalTasks.id, args.externalTaskId),
          )!,
        ),
      )
      .limit(1);

    if (!row) {
      return this.fail('MCP_NOT_FOUND', `Jira task ${args.externalTaskId} not found.`);
    }

    return {
      provider: 'jira',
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

  private async calendarListEvents(
    args: z.infer<typeof calendarListEventsArgsSchema>,
    auth: McpAuthContext,
  ): Promise<Record<string, unknown>> {
    const canUseGoogle = await this.hasConnectedIntegrationForAuth(auth, 'google_calendar');
    const canUseOutlook = await this.hasConnectedIntegrationForAuth(auth, 'outlook_calendar');
    const canUseCaldav = await this.hasConnectedIntegrationForAuth(auth, 'caldav_calendar');
    if (!canUseGoogle && !canUseOutlook && !canUseCaldav) {
      return this.integrationNotConnected('outlook_calendar');
    }

    const from = args.from ? new Date(args.from) : new Date();
    const to = args.to ? new Date(args.to) : new Date(from.getTime() + 14 * 24 * 60 * 60 * 1000);

    const rows = await this.drizzle.db
      .select()
      .from(calendarEvents)
      .where(
        and(
          eq(calendarEvents.organizationId, auth.organizationId),
          eq(calendarEvents.userId, auth.userId),
          gte(calendarEvents.startTime, from),
          lte(calendarEvents.startTime, to),
        ),
      )
      .orderBy(asc(calendarEvents.startTime))
      .limit(args.limit);

    return {
      provider: 'calendar',
      count: rows.length,
      items: rows.map((event) => ({
        id: event.id,
        provider: event.provider,
        externalEventId: event.externalEventId,
        title: event.title,
        startTime: event.startTime,
        endTime: event.endTime,
        meetingUrl: event.meetingUrl,
        sourceUrl: event.sourceUrl,
        attendees: event.attendees,
        isDismissed: event.isDismissed,
      })),
    };
  }

  private async calendarCreateEvent(
    args: z.infer<typeof calendarCreateEventArgsSchema>,
    auth: McpAuthContext,
  ): Promise<Record<string, unknown>> {
    await this.assertIntegrationUse(auth, 'outlook_calendar');
    const accessToken = await this.microsoftOAuth.getAccessToken(auth.userId);
    if (!accessToken) {
      return this.integrationNotConnected('outlook_calendar');
    }

    const event = await this.microsoftGraphRequest<Record<string, unknown>>(
      accessToken,
      '/me/events',
      {
        method: 'POST',
        body: this.buildMicrosoftEventBody(args),
      },
    );

    return { provider: 'outlook_calendar', event };
  }

  private async calendarUpdateEvent(
    args: z.infer<typeof calendarUpdateEventArgsSchema>,
    auth: McpAuthContext,
  ): Promise<Record<string, unknown>> {
    await this.assertIntegrationUse(auth, 'outlook_calendar');
    const accessToken = await this.microsoftOAuth.getAccessToken(auth.userId);
    if (!accessToken) {
      return this.integrationNotConnected('outlook_calendar');
    }

    const { externalEventId, ...changes } = args;
    const event = await this.microsoftGraphRequest<Record<string, unknown>>(
      accessToken,
      `/me/events/${encodeURIComponent(externalEventId)}`,
      {
        method: 'PATCH',
        body: this.buildMicrosoftEventBody(changes),
      },
    );

    return { provider: 'outlook_calendar', event };
  }

  private buildMicrosoftEventBody(input: {
    title?: string;
    startTime?: string;
    endTime?: string;
    attendees?: string[];
    description?: string;
    location?: string;
  }): Record<string, unknown> {
    return {
      ...(input.title && { subject: input.title }),
      ...(input.description && {
        body: { contentType: 'text', content: input.description },
      }),
      ...(input.location && { location: { displayName: input.location } }),
      ...(input.startTime && {
        start: { dateTime: new Date(input.startTime).toISOString(), timeZone: 'UTC' },
      }),
      ...(input.endTime && {
        end: { dateTime: new Date(input.endTime).toISOString(), timeZone: 'UTC' },
      }),
      ...(input.attendees && {
        attendees: input.attendees.map((email) => ({
          emailAddress: { address: email },
          type: 'required',
        })),
      }),
    };
  }

  private async microsoftGraphRequest<T>(
    accessToken: string,
    path: string,
    options: { method: 'POST' | 'PATCH'; body: Record<string, unknown> },
  ): Promise<T> {
    const response = await fetch(`https://graph.microsoft.com/v1.0${path}`, {
      method: options.method,
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(options.body),
    });
    const payload = (await response.json().catch(() => ({}))) as T;
    if (!response.ok) {
      throw new Error(`Microsoft Graph request failed (${response.status})`);
    }
    return payload;
  }

  private async vercelListProjects(
    args: z.infer<typeof vercelListProjectsArgsSchema>,
    auth: McpAuthContext,
  ): Promise<Record<string, unknown>> {
    await this.assertIntegrationUse(auth, 'vercel');
    const accessToken = await this.vercelOAuth.getAccessToken(auth.organizationId);
    if (!accessToken) {
      return this.integrationNotConnected('vercel');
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
      return this.integrationNotConnected('vercel');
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
      return this.integrationNotConnected('vercel');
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

  private async githubListRepositories(
    args: z.infer<typeof githubListRepositoriesArgsSchema>,
    auth: McpAuthContext,
  ): Promise<Record<string, unknown>> {
    await this.assertIntegrationUse(auth, 'github');
    const access = await this.githubApp.getInstallationAccess(auth.organizationId);
    if (!access) {
      return this.integrationNotConnected('github');
    }

    const repos = await this.githubApp.listRepos(auth.organizationId);
    const items = repos.slice(0, args.limit);
    return {
      provider: 'github',
      count: items.length,
      items,
    };
  }

  private async githubSearchIssues(
    args: z.infer<typeof githubSearchIssuesArgsSchema>,
    auth: McpAuthContext,
  ): Promise<Record<string, unknown>> {
    await this.assertIntegrationUse(auth, 'github');
    const access = await this.githubApp.getInstallationAccess(auth.organizationId);
    if (!access) {
      return this.integrationNotConnected('github');
    }

    const config = this.githubInstallationConfig(access);
    const scope = this.resolveGitHubSearchScope(args.repository, config);
    const searchParts = [args.query, `is:issue`, `state:${args.state}`];
    if (scope.repository) searchParts.push(`repo:${scope.repository}`);
    if (scope.owner) searchParts.push(`org:${scope.owner}`);

    const data = await this.githubApp.githubRequest<{
      total_count?: number;
      items?: Record<string, unknown>[];
    }>(
      auth.organizationId,
      `/search/issues?q=${encodeURIComponent(searchParts.join(' '))}&per_page=${args.limit}`,
    );
    const items = Array.isArray(data.items) ? data.items : [];
    return {
      provider: 'github',
      count: items.length,
      total: data.total_count ?? items.length,
      items: items.map((item) => this.mapGithubIssue(item)),
    };
  }

  private async githubGetIssue(
    args: z.infer<typeof githubGetIssueArgsSchema>,
    auth: McpAuthContext,
  ): Promise<Record<string, unknown>> {
    await this.assertIntegrationUse(auth, 'github');
    const access = await this.githubApp.getInstallationAccess(auth.organizationId);
    if (!access) {
      return this.integrationNotConnected('github');
    }

    const repository = this.requireAllowedRepository(args.repository, access);
    const [owner, repo] = repository.split('/');
    const item = await this.githubApp.githubRequest<Record<string, unknown>>(
      auth.organizationId,
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues/${args.issueNumber}`,
    );
    return { provider: 'github', item: this.mapGithubIssue(item) };
  }

  private async githubSearchPullRequests(
    args: z.infer<typeof githubSearchPullRequestsArgsSchema>,
    auth: McpAuthContext,
  ): Promise<Record<string, unknown>> {
    await this.assertIntegrationUse(auth, 'github');
    const access = await this.githubApp.getInstallationAccess(auth.organizationId);
    if (!access) {
      return this.integrationNotConnected('github');
    }

    const config = this.githubInstallationConfig(access);
    const scope = this.resolveGitHubSearchScope(args.repository, config);
    const searchParts = [args.query, `is:pr`, `state:${args.state}`];
    if (scope.repository) searchParts.push(`repo:${scope.repository}`);
    if (scope.owner) searchParts.push(`org:${scope.owner}`);

    const data = await this.githubApp.githubRequest<{
      total_count?: number;
      items?: Record<string, unknown>[];
    }>(
      auth.organizationId,
      `/search/issues?q=${encodeURIComponent(searchParts.join(' '))}&per_page=${args.limit}`,
    );
    const items = Array.isArray(data.items) ? data.items : [];
    return {
      provider: 'github',
      count: items.length,
      total: data.total_count ?? items.length,
      items: items.map((item) => this.mapGithubIssue(item, 'pull_request')),
    };
  }

  private async githubGetPullRequest(
    args: z.infer<typeof githubGetPullRequestArgsSchema>,
    auth: McpAuthContext,
  ): Promise<Record<string, unknown>> {
    await this.assertIntegrationUse(auth, 'github');
    const access = await this.githubApp.getInstallationAccess(auth.organizationId);
    if (!access) {
      return this.integrationNotConnected('github');
    }

    const repository = this.requireAllowedRepository(args.repository, access);
    const [owner, repo] = repository.split('/');
    const item = await this.githubApp.githubRequest<Record<string, unknown>>(
      auth.organizationId,
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls/${args.pullNumber}`,
    );
    return {
      provider: 'github',
      item: {
        id: item.id,
        number: item.number,
        title: item.title,
        state: item.state,
        htmlUrl: item.html_url,
        draft: item.draft,
        merged: item.merged,
        user: this.readGithubLogin(item.user),
        updatedAt: item.updated_at,
        type: 'pull_request',
      },
    };
  }

  private async githubGetFile(
    args: z.infer<typeof githubGetFileArgsSchema>,
    auth: McpAuthContext,
  ): Promise<Record<string, unknown>> {
    await this.assertIntegrationUse(auth, 'github');
    const access = await this.githubApp.getInstallationAccess(auth.organizationId);
    if (!access) {
      return this.integrationNotConnected('github');
    }

    const repository = this.requireAllowedRepository(args.repository, access);
    const [owner, repo] = repository.split('/');
    const ref = args.ref ? `?ref=${encodeURIComponent(args.ref)}` : '';
    const item = await this.githubApp.githubRequest<Record<string, unknown>>(
      auth.organizationId,
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${encodeURIComponent(args.path)}${ref}`,
    );
    const encoded = typeof item.content === 'string' ? item.content.replace(/\n/g, '') : '';
    const content =
      item.encoding === 'base64' && encoded
        ? Buffer.from(encoded, 'base64').toString('utf8')
        : typeof item.content === 'string'
          ? item.content
          : null;
    return {
      provider: 'github',
      item: {
        path: item.path,
        name: item.name,
        sha: item.sha,
        size: item.size,
        htmlUrl: item.html_url,
        content,
      },
    };
  }

  private async githubListWorkflowRuns(
    args: z.infer<typeof githubListWorkflowRunsArgsSchema>,
    auth: McpAuthContext,
  ): Promise<Record<string, unknown>> {
    await this.assertIntegrationUse(auth, 'github');
    const access = await this.githubApp.getInstallationAccess(auth.organizationId);
    if (!access) {
      return this.integrationNotConnected('github');
    }

    const repository = this.requireAllowedRepository(args.repository, access);
    const [owner, repo] = repository.split('/');
    const data = await this.githubApp.githubRequest<{
      total_count?: number;
      workflow_runs?: Record<string, unknown>[];
    }>(
      auth.organizationId,
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/actions/runs?per_page=${args.limit}`,
    );
    const runs = Array.isArray(data.workflow_runs) ? data.workflow_runs : [];
    return {
      provider: 'github',
      count: runs.length,
      total: data.total_count ?? runs.length,
      items: runs.map((run) => ({
        id: run.id,
        name: run.name,
        status: run.status,
        conclusion: run.conclusion,
        htmlUrl: run.html_url,
        headBranch: run.head_branch,
        event: run.event,
        updatedAt: run.updated_at,
      })),
    };
  }

  private async githubProposeAction(
    args: z.infer<typeof githubProposeActionArgsSchema>,
    auth: McpAuthContext,
  ): Promise<Record<string, unknown>> {
    await this.assertIntegrationUse(auth, 'github');
    if (args.actionType === 'launch_implementation') {
      return this.codingProposeImplementation(
        this.launchImplementationArgsFromPayload(args.payload),
        auth,
      );
    }
    return this.integrationProposeAction(
      {
        provider: 'coding_agent',
        actionType: args.actionType,
        payload: args.payload,
      },
      auth,
    );
  }

  private resolveGitHubSearchScope(
    requestedRepository: string | undefined,
    config: { repositories: string[]; owners: string[] },
  ): { repository?: string; owner?: string } {
    const normalizedRequested = requestedRepository
      ? this.normalizeGitHubRepository(requestedRepository)
      : undefined;
    if (requestedRepository && !normalizedRequested) {
      throw new BadRequestException('GitHub repository must be in owner/repo format.');
    }

    const allowedRepositories = new Map(
      config.repositories
        .map(
          (repository) => [this.normalizeGitHubRepository(repository), repository.trim()] as const,
        )
        .filter((entry): entry is readonly [string, string] => Boolean(entry[0])),
    );
    if (allowedRepositories.size > 0) {
      if (normalizedRequested) {
        const allowedRepository = allowedRepositories.get(normalizedRequested);
        if (!allowedRepository) {
          throw new ForbiddenException(
            'Requested GitHub repository is outside the connected integration scope.',
          );
        }
        return { repository: allowedRepository };
      }

      if (allowedRepositories.size === 1) {
        return { repository: Array.from(allowedRepositories.values())[0] };
      }

      throw new BadRequestException('Select an allowed GitHub repository before searching issues.');
    }

    const allowedOwners = new Map(
      config.owners
        .map((owner) => [this.normalizeGitHubOwner(owner), owner.trim()] as const)
        .filter((entry): entry is readonly [string, string] => Boolean(entry[0])),
    );
    if (allowedOwners.size > 0) {
      if (normalizedRequested) {
        const owner = normalizedRequested.split('/')[0];
        if (!allowedOwners.has(owner)) {
          throw new ForbiddenException(
            'Requested GitHub repository owner is outside the connected integration scope.',
          );
        }
        return { repository: requestedRepository?.trim() };
      }

      if (allowedOwners.size === 1) {
        return { owner: Array.from(allowedOwners.values())[0] };
      }

      throw new BadRequestException(
        'Select a repository within an allowed GitHub owner before searching issues.',
      );
    }

    return normalizedRequested ? { repository: requestedRepository?.trim() } : {};
  }

  private launchImplementationArgsFromPayload(
    payload: Record<string, unknown> | undefined,
  ): z.infer<typeof codingProposeImplementationArgsSchema> {
    const taskId = typeof payload?.taskId === 'string' ? payload.taskId.trim() : '';
    const title = typeof payload?.title === 'string' ? payload.title.trim() : '';
    const prompt = typeof payload?.prompt === 'string' ? payload.prompt.trim() : '';
    if (!taskId && !title && !prompt) {
      throw new BadRequestException('Describe the work to implement.');
    }
    const repo =
      typeof payload?.repo === 'string' && payload.repo.trim() ? payload.repo : undefined;
    const branch =
      typeof payload?.branch === 'string' && payload.branch.trim() ? payload.branch : undefined;
    return {
      taskId: taskId || undefined,
      title: title || undefined,
      prompt: prompt || undefined,
      provider: this.readCodingAgentProvider(payload),
      repo,
      branch,
    };
  }

  private readCodingAgentProvider(
    payload: Record<string, unknown> | undefined,
  ): CodingAgentProvider | undefined {
    return isCodingAgentProvider(payload?.provider) ? payload.provider : undefined;
  }

  private async assertCodingAgentAccess(
    auth: McpAuthContext,
    provider?: CodingAgentProvider,
  ): Promise<CodingAgentProvider[]> {
    const requestUser = await this.buildRequestUser(auth);
    const context = {
      userId: auth.userId,
      organizationId: auth.organizationId,
      role: (requestUser.membership?.role ?? 'member') as RoleValue,
    };

    const allowed = await this.permissions.usableCodingAgents(context);
    if (provider ? !allowed.includes(provider) : allowed.length === 0) {
      throw new ForbiddenException(
        `You do not have access to ${provider ? CODING_AGENT_LABELS[provider] : CODING_AGENT_NAMES}`,
      );
    }
    return allowed;
  }

  private async codingProposeImplementation(
    args: z.infer<typeof codingProposeImplementationArgsSchema>,
    auth: McpAuthContext,
  ): Promise<Record<string, unknown>> {
    const allowedProviders = await this.assertCodingAgentAccess(auth, args.provider);

    const proposal = await this.implementations.createProposal({
      taskId: args.taskId,
      title: args.title,
      prompt: args.prompt,
      provider: args.provider,
      repo: args.repo,
      branch: args.branch,
      organizationId: auth.organizationId,
      userId: auth.userId,
      allowedProviders,
    });

    return {
      status: proposal.status,
      proposalId: proposal.proposalId,
      autoApproved: proposal.autoApproved,
      actionType: proposal.actionType,
      provider: proposal.provider,
      repoFullName: proposal.repoFullName,
      branch: proposal.branch,
      taskId: proposal.taskId,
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
    if (args.provider === 'coding_agent') {
      if (args.actionType === 'launch_implementation') {
        return this.codingProposeImplementation(
          this.launchImplementationArgsFromPayload(args.payload),
          auth,
        );
      }
      await this.assertCodingAgentAccess(auth, this.readCodingAgentProvider(args.payload));
    } else {
      await this.assertIntegrationUse(auth, args.provider);
    }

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
          throw new Error(
            `Vercel API request failed (${response.status}): ${JSON.stringify(parsed)}`,
          );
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

  private githubInstallationConfig(access: {
    accountLogin: string;
    allowedRepositories: string[];
  }): { repositories: string[]; owners: string[] } {
    return {
      repositories: access.allowedRepositories,
      owners: access.accountLogin ? [access.accountLogin] : [],
    };
  }

  private requireAllowedRepository(
    repository: string,
    access: { allowedRepositories: string[]; accountLogin: string },
  ): string {
    const scope = this.resolveGitHubSearchScope(repository, this.githubInstallationConfig(access));
    if (!scope.repository) {
      throw new BadRequestException('GitHub repository must be in owner/repo format.');
    }
    return scope.repository;
  }

  private mapGithubIssue(
    item: Record<string, unknown>,
    type?: 'issue' | 'pull_request',
  ): Record<string, unknown> {
    return {
      id: item.id,
      number: item.number,
      title: item.title,
      state: item.state,
      htmlUrl: item.html_url,
      repositoryUrl: item.repository_url,
      updatedAt: item.updated_at,
      type: type ?? (item.pull_request ? 'pull_request' : 'issue'),
    };
  }

  private readGithubLogin(value: unknown): string | null {
    if (!value || typeof value !== 'object') return null;
    const login = (value as { login?: unknown }).login;
    return typeof login === 'string' ? login : null;
  }

  private normalizeGitHubRepository(repository: string | undefined): string | undefined {
    const trimmed = repository?.trim();
    if (!trimmed) return undefined;
    const parts = trimmed.split('/');
    if (parts.length !== 2 || !parts[0] || !parts[1]) return undefined;
    return `${parts[0].toLowerCase()}/${parts[1].toLowerCase()}`;
  }

  private normalizeGitHubOwner(owner: string | undefined): string | undefined {
    const trimmed = owner?.trim();
    return trimmed ? trimmed.toLowerCase() : undefined;
  }

  private async buildRequestUser(auth: McpAuthContext): Promise<RequestUser> {
    const [membership] = await this.drizzle.db
      .select()
      .from(members)
      .where(and(eq(members.userId, auth.userId), eq(members.organizationId, auth.organizationId)))
      .limit(1);

    const role = (membership?.role ?? 'member') as RoleValue;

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
      permissions: membership
        ? this.permissions.getEffectivePermissions({
            userId: auth.userId,
            organizationId: auth.organizationId,
            role,
          })
        : [],
      slackIdentity: null,
    };
  }

  private async assertIntegrationUse(
    auth: McpAuthContext,
    integrationType: McpIntegrationProvider,
  ): Promise<void> {
    const canUse = await this.canUseIntegrationForAuth(auth, integrationType);
    if (!canUse) {
      throw new McpIntegrationAccessError(integrationType);
    }
  }

  private async canUseIntegrationForAuth(
    auth: McpAuthContext,
    integrationType: McpIntegrationProvider,
  ): Promise<boolean> {
    const [membership] = await this.drizzle.db
      .select({ role: members.role })
      .from(members)
      .where(and(eq(members.userId, auth.userId), eq(members.organizationId, auth.organizationId)))
      .limit(1);

    const role = (membership?.role ?? 'member') as 'member' | 'admin' | 'owner';
    return this.permissions.canUseIntegration(
      { userId: auth.userId, organizationId: auth.organizationId, role },
      integrationType,
    );
  }

  private async hasConnectedIntegrationForAuth(
    auth: McpAuthContext,
    integrationType: McpIntegrationProvider,
  ): Promise<boolean> {
    const canUse = await this.canUseIntegrationForAuth(auth, integrationType);
    if (!canUse) return false;

    switch (integrationType) {
      case 'linear': {
        const [connection] = await this.drizzle.db
          .select({ id: taskProviderConnections.id })
          .from(taskProviderConnections)
          .where(
            and(
              eq(taskProviderConnections.organizationId, auth.organizationId),
              eq(taskProviderConnections.providerType, 'LINEAR'),
            ),
          )
          .limit(1);
        return Boolean(connection);
      }
      case 'jira': {
        const [connection] = await this.drizzle.db
          .select({ id: taskProviderConnections.id })
          .from(taskProviderConnections)
          .where(
            and(
              eq(taskProviderConnections.organizationId, auth.organizationId),
              eq(taskProviderConnections.providerType, 'JIRA'),
            ),
          )
          .limit(1);
        return Boolean(connection);
      }
      case 'slack': {
        const [workspace] = await this.drizzle.db
          .select({ id: slackWorkspaces.id })
          .from(slackWorkspaces)
          .where(eq(slackWorkspaces.organizationId, auth.organizationId))
          .limit(1);
        return Boolean(workspace);
      }
      case 'google_calendar': {
        const [token] = await this.drizzle.db
          .select({ id: googleOAuthTokens.id })
          .from(googleOAuthTokens)
          .where(eq(googleOAuthTokens.userId, auth.userId))
          .limit(1);
        return Boolean(token);
      }
      case 'outlook_calendar': {
        const [token] = await this.drizzle.db
          .select({ id: microsoftOAuthTokens.id })
          .from(microsoftOAuthTokens)
          .where(eq(microsoftOAuthTokens.userId, auth.userId))
          .limit(1);
        return Boolean(token);
      }
      case 'caldav_calendar': {
        const [account] = await this.drizzle.db
          .select({ id: caldavAccounts.id })
          .from(caldavAccounts)
          .where(eq(caldavAccounts.userId, auth.userId))
          .limit(1);
        return Boolean(account);
      }
      case 'calendly':
      case 'calcom': {
        const [connection] = await this.drizzle.db
          .select({ id: bookingProviderConnections.id })
          .from(bookingProviderConnections)
          .where(
            and(
              eq(bookingProviderConnections.userId, auth.userId),
              eq(bookingProviderConnections.provider, integrationType),
            ),
          )
          .limit(1);
        return Boolean(connection);
      }
      case 'vercel': {
        const status = await this.vercelOAuth.getStatus(auth.organizationId);
        return status.isConnected === true;
      }
      case 'github': {
        const status = await this.githubApp.getStatus(auth.organizationId);
        return status.isConnected === true;
      }
      case 'posthog':
        return this.posthog.isReady(auth.organizationId);
      case 'notion': {
        // Notion connections are per-user, not per-organization.
        const [connection] = await this.drizzle.db
          .select({ id: notionConnections.id })
          .from(notionConnections)
          .where(eq(notionConnections.userId, auth.userId))
          .limit(1);
        return Boolean(connection);
      }
      case 'gmail': {
        const status = await this.gmailOAuth.getAgentStatus(auth.userId);
        return status.connected && !status.needsReauth;
      }
    }
  }

  /**
   * Runs one Notion API call for the authenticated user, converting a
   * missing/revoked connection into the standard connect-prompt payload.
   *
   * Bypasses redactSensitive: Notion results carry USER-DEFINED database
   * column names as object keys (e.g. "Token Count", "Refresh Date"), which
   * would false-positive the sensitive-key pattern and corrupt real data.
   * NotionApiService never returns credentials, so redaction adds no value.
   */
  private async callNotionTool(
    auth: McpAuthContext,
    run: (userId: string) => Promise<unknown>,
  ): Promise<Record<string, unknown>> {
    try {
      const data = (await run(auth.userId)) as Record<string, unknown>;
      return {
        content: [{ type: 'text', text: JSON.stringify(data, null, 2) }],
        data,
        isError: false,
      };
    } catch (error) {
      if (error instanceof NotionNotConnectedError) {
        return this.integrationNotConnected('notion');
      }
      throw error;
    }
  }

  private async callGmailTool(
    auth: McpAuthContext,
    run: (userId: string) => Promise<Record<string, unknown>>,
  ): Promise<Record<string, unknown>> {
    try {
      return this.ok(await run(auth.userId));
    } catch (error) {
      if (error instanceof GmailNotConnectedError) {
        return this.integrationNotConnected('gmail');
      }
      throw error;
    }
  }

  private async assertMeetingRead(auth: McpAuthContext): Promise<void> {
    const [membership] = await this.drizzle.db
      .select({ role: members.role })
      .from(members)
      .where(and(eq(members.userId, auth.userId), eq(members.organizationId, auth.organizationId)))
      .limit(1);

    if (!membership) {
      throw new ForbiddenException('You do not belong to this organization');
    }

    const role = (membership.role ?? 'member') as 'member' | 'admin' | 'owner';
    const hasMeetingRead = this.permissions.hasPermission(
      { userId: auth.userId, organizationId: auth.organizationId, role },
      Permission.MEETING_VIEW,
    );

    if (!hasMeetingRead) {
      throw new ForbiddenException('You do not have permission to view meetings');
    }
  }

  private buildMeetingAccessCondition(auth: McpAuthContext) {
    return buildMeetingAccessCondition(auth);
  }

  private tokenizeQuery(query: string): string[] {
    return Array.from(
      new Set(
        query
          .toLowerCase()
          .split(/[^a-z0-9]+/)
          .map((token) => token.trim())
          .filter((token) => token.length > 1),
      ),
    );
  }

  private lexicalScore(queryTokens: string[], text: string): number {
    if (!queryTokens.length) return 0;
    const normalized = text.toLowerCase();
    let hitCount = 0;
    for (const token of queryTokens) {
      if (normalized.includes(token)) {
        hitCount += 1;
      }
    }
    return hitCount / queryTokens.length;
  }

  private trimByBudget(text: string, tokenBudget: number): string {
    if (!text) return text;
    const estimatedChars = Math.max(200, tokenBudget * 4);
    return text.length <= estimatedChars
      ? text
      : `${text.slice(0, estimatedChars)}\n\n...[trimmed]`;
  }

  private ok(data: Record<string, unknown>): Record<string, unknown> {
    if (this.isMcpToolResult(data)) {
      return data;
    }

    const safeData = this.redactSensitive(data);
    return {
      content: [{ type: 'text', text: JSON.stringify(safeData, null, 2) }],
      data: safeData,
      isError: false,
    };
  }

  private isMcpToolResult(input: Record<string, unknown>): boolean {
    return (
      Array.isArray(input.content) &&
      typeof input.data === 'object' &&
      input.data !== null &&
      typeof input.isError === 'boolean'
    );
  }

  private integrationNotConnected(provider: McpIntegrationProvider): Record<string, unknown> {
    const integrationName = MCP_PROVIDER_LABEL[provider];
    return this.fail('MCP_NOT_CONNECTED', `${integrationName} integration is not connected.`, {
      type: 'connect_prompt',
      notConnected: true,
      integrationType: provider,
      integrationName,
      reason: 'not_connected',
      requiredAction: 'connect',
      scope: MCP_PROVIDER_SCOPE[provider],
      message: `I can help with that, but ${integrationName} isn't connected yet. Connect it and I'll continue.`,
    });
  }

  private integrationReconnectRequired(
    provider: McpIntegrationProvider,
    message?: string,
  ): Record<string, unknown> {
    const integrationName = MCP_PROVIDER_LABEL[provider];
    return this.fail(
      'MCP_RECONNECT_REQUIRED',
      message ?? `Reconnect ${integrationName} to finish setup.`,
      {
        type: 'connect_prompt',
        notConnected: true,
        integrationType: provider,
        integrationName,
        reason: 'reconnect_required',
        requiredAction: 'reconnect',
        scope: MCP_PROVIDER_SCOPE[provider],
        message:
          message ??
          `I can help with that, but ${integrationName} needs to be reconnected. Reconnect it and I'll continue.`,
      },
    );
  }

  private integrationProjectRequired(
    provider: McpIntegrationProvider,
    message?: string,
  ): Record<string, unknown> {
    const integrationName = MCP_PROVIDER_LABEL[provider];
    return this.fail(
      'MCP_PROJECT_REQUIRED',
      message ?? `Select a ${integrationName} project for this query.`,
      {
        type: 'connect_prompt',
        notConnected: true,
        integrationType: provider,
        integrationName,
        reason: 'setup_required',
        requiredAction: 'select_project',
        scope: MCP_PROVIDER_SCOPE[provider],
        message:
          message ??
          `I can help with that, but I need a ${integrationName} project selected first. Pick one and I'll continue.`,
      },
    );
  }

  /**
   * Runs a PostHog MCP tool, converting known setup/auth BadRequestExceptions
   * into structured connect_prompt payloads instead of bare HTTP/JSON-RPC errors.
   */
  private async callPosthogTool(
    run: () => Promise<Record<string, unknown>>,
  ): Promise<Record<string, unknown>> {
    try {
      return this.ok(await run());
    } catch (error) {
      const mapped = this.mapPosthogRequirementError(error);
      if (mapped) return mapped;
      throw error;
    }
  }

  private mapPosthogRequirementError(error: unknown): Record<string, unknown> | null {
    const message =
      error instanceof BadRequestException
        ? this.extractHttpExceptionMessage(error)
        : error instanceof Error
          ? error.message
          : null;
    if (!message) return null;

    if (/posthog is not connected/i.test(message)) {
      return this.integrationNotConnected('posthog');
    }
    if (/reconnect posthog/i.test(message)) {
      return this.integrationReconnectRequired(
        'posthog',
        "I can help with that, but PostHog needs to be reconnected. Reconnect it and I'll continue.",
      );
    }
    if (
      /select (a )?posthog project/i.test(message) ||
      /select a project from your connected posthog account/i.test(message)
    ) {
      return this.integrationProjectRequired(
        'posthog',
        "I can help with that, but I need a PostHog project selected first. Pick one and I'll continue.",
      );
    }
    return null;
  }

  private extractHttpExceptionMessage(error: BadRequestException): string | null {
    const response = error.getResponse();
    if (typeof response === 'string') return response;
    if (response && typeof response === 'object') {
      const record = response as Record<string, unknown>;
      if (typeof record.message === 'string') return record.message;
      if (Array.isArray(record.message) && typeof record.message[0] === 'string') {
        return record.message[0];
      }
    }
    return error.message || null;
  }

  private fail(
    code: string,
    message: string,
    metadata?: Record<string, unknown>,
  ): Record<string, unknown> {
    const data = { code, message, ...(metadata ?? {}) };
    return {
      content: [{ type: 'text', text: JSON.stringify(data, null, 2) }],
      data,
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
