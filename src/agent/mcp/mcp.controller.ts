import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { randomUUID } from 'crypto';
import { PosthogAnalyticsService } from '@/intelligence/ai';
import {
  GATEWAY_ANALYTICS_EVENTS,
  trackGatewayEvent,
} from '@/intelligence/analytics/collabute-analytics';
import { Public } from '@/core/common/decorators/public.decorator';
import {
  initializeParamsSchema,
  mcpJsonRpcRequestSchema,
  promptsGetParamsSchema,
  resourcesReadParamsSchema,
  toolsCallParamsSchema,
} from './mcp.schemas';
import { McpAuthGuard } from './mcp-auth.guard';
import { McpTransportGuard } from './mcp-transport.guard';
import {
  McpIntegrationAccessError,
  McpRegistryService,
  McpScopeError,
} from './mcp-registry.service';
import { PosthogReconnectRequiredError } from '@/integrations/posthog-mcp';
import { MCP_ERROR_CODES, type McpAuthContext, type McpJsonRpcRequest } from './mcp.types';
import { McpAuditService } from './mcp-audit.service';
import { negotiateMcpProtocolVersion } from './mcp-protocol';

type McpRequest = Request & { mcpAuth?: McpAuthContext };
const MAX_RESULT_BYTES = 1_000_000;
const SENSITIVE_KEY_PATTERN = /(token|secret|password|authorization|cookie|api[_-]?key|refresh)/i;

@Controller('api/mcp')
@UseGuards(McpTransportGuard)
export class McpController {
  constructor(
    private readonly registry: McpRegistryService,
    private readonly audit: McpAuditService,
    private readonly analytics: PosthogAnalyticsService,
  ) {}

  @Get()
  @Public()
  stream(@Res() response: Response) {
    // We deliberately do not maintain a server-initiated SSE stream. Streamable
    // HTTP requires a 405 here instead of an unrelated discovery document.
    return response.status(HttpStatus.METHOD_NOT_ALLOWED).setHeader('Allow', 'POST').end();
  }

  @Post()
  @Public()
  @HttpCode(200)
  @UseGuards(McpAuthGuard)
  async handle(@Req() request: McpRequest, @Body() body: unknown) {
    const startedAt = Date.now();
    const requestId = this.getRequestId(request);

    const parsed = mcpJsonRpcRequestSchema.safeParse(body);
    if (!parsed.success) {
      trackGatewayEvent(this.analytics, {
        event: GATEWAY_ANALYTICS_EVENTS.API_REQUEST_FAILED,
        distinctId: requestId,
        properties: {
          requestId,
          method: 'invalid_request',
          status: 'invalid_request',
          latencyMs: Date.now() - startedAt,
        },
      });
      throw new BadRequestException({
        jsonrpc: '2.0',
        id: null,
        error: {
          code: MCP_ERROR_CODES.INVALID_REQUEST,
          message: 'Invalid JSON-RPC request',
          data: { issues: parsed.error.errors },
        },
      });
    }
    const method = parsed.data.method;
    const toolName =
      parsed.data.method === 'tools/call' ? this.extractToolName(parsed.data.params) : undefined;

    const auth = request.mcpAuth;
    const id = parsed.data.id ?? null;
    if (!auth) {
      return this.error(id, MCP_ERROR_CODES.UNAUTHENTICATED, 'Unauthenticated', {
        hint: 'Authenticate with OAuth before sending MCP requests. Start with /api/mcp/oauth/authorize or /api/mcp/oauth/device/start.',
      });
    }

    let response:
      | ReturnType<McpController['success']>
      | ReturnType<McpController['error']>
      | undefined;
    try {
      const dispatchPayload = this.prepareToolCallForDispatch(parsed.data);
      response = await this.dispatch(dispatchPayload, auth);
    } catch (error) {
      if (error instanceof McpScopeError) {
        response = this.error(
          id,
          MCP_ERROR_CODES.FORBIDDEN_SCOPE,
          `Missing required scope: ${error.requiredScope}`,
          {
            requiredScope: error.requiredScope,
            toolName: error.toolName,
            hint: `Re-authorize this MCP connection and include scope ${error.requiredScope}.`,
          },
        );
      } else if (error instanceof McpIntegrationAccessError) {
        const integrationName = this.integrationName(error.provider);
        response = this.error(id, MCP_ERROR_CODES.FORBIDDEN_SCOPE, error.message, {
          type: 'access_prompt',
          notConnected: false,
          integrationType: error.provider,
          integrationName,
          reason: 'permission_denied',
          requiredAction: 'ask_admin',
          message: `I can help with that, but you don't have access to ${integrationName} yet. Ask an admin to enable it for this workspace.`,
        });
      } else if (error instanceof PosthogReconnectRequiredError) {
        response = this.error(id, MCP_ERROR_CODES.UPSTREAM_ERROR, error.message, {
          type: 'reconnect_prompt',
          notConnected: false,
          integrationType: 'posthog',
          integrationName: 'PostHog',
          reason: 'reconnect_required',
          requiredAction: 'connect',
          message:
            "Your PostHog connection expired and can't refresh. Reconnect PostHog and I'll continue.",
        });
      } else {
        const posthogRequirement =
          typeof toolName === 'string' && toolName.startsWith('posthog.')
            ? this.mapPosthogRequirementException(error)
            : null;
        if (posthogRequirement) {
          response = this.error(
            id,
            MCP_ERROR_CODES.INTERNAL_ERROR,
            posthogRequirement.message,
            posthogRequirement.data,
          );
        } else {
          response = this.error(
            id,
            MCP_ERROR_CODES.INTERNAL_ERROR,
            error instanceof Error ? error.message : 'Unexpected MCP error',
          );
        }
      }
    }

    if (response) {
      const resultSizeBytes = Buffer.byteLength(JSON.stringify(response), 'utf8');
      if (resultSizeBytes > MAX_RESULT_BYTES) {
        response = this.error(
          id,
          MCP_ERROR_CODES.INTERNAL_ERROR,
          'MCP result exceeded maximum response size',
        );
      }
    }

    await this.audit.log({
      requestId,
      method,
      toolName,
      clientId: auth.clientId,
      scopeSet: auth.scopes,
      authFlow: auth.authFlow,
      redactedArgsSummary: this.summarizeArgs(parsed.data.params),
      status: response && 'error' in response ? 'error' : 'success',
      errorCode: response && 'error' in response ? String(response.error.code) : undefined,
      latencyMs: Date.now() - startedAt,
      resultSizeBytes: response ? Buffer.byteLength(JSON.stringify(response), 'utf8') : 0,
      organizationId: auth.organizationId,
      userId: auth.userId,
      metadata: this.buildAuditMetadata(auth.tokenId, parsed.data.params, response),
    });

    trackGatewayEvent(this.analytics, {
      event:
        response && 'error' in response
          ? GATEWAY_ANALYTICS_EVENTS.API_REQUEST_FAILED
          : GATEWAY_ANALYTICS_EVENTS.API_REQUEST_MADE,
      distinctId: auth.userId || requestId,
      organizationId: auth.organizationId,
      properties: {
        requestId,
        method,
        toolName,
        authFlow: auth.authFlow,
        clientId: auth.clientId,
        latencyMs: Date.now() - startedAt,
        status: response && 'error' in response ? 'error' : 'success',
        errorCode: response && 'error' in response ? response.error.code : undefined,
      },
    });

    this.capturePosthogMcpAnalytics({
      requestId,
      payload: parsed.data,
      response,
      auth,
      latencyMs: Date.now() - startedAt,
    });

    return response;
  }

  private async dispatch(payload: McpJsonRpcRequest, auth: McpAuthContext) {
    const id = payload.id ?? null;

    switch (payload.method) {
      case 'initialize': {
        const parsed = initializeParamsSchema.safeParse(payload.params);
        if (!parsed.success) {
          return this.error(id, MCP_ERROR_CODES.INVALID_PARAMS, 'Invalid initialize params');
        }

        return this.success(id, {
          protocolVersion: negotiateMcpProtocolVersion(
            parsed.data?.protocolVersion ?? '2025-03-26',
          ),
          serverInfo: {
            name: 'collabute-mcp',
            version: '1.0.0',
          },
          capabilities: {
            tools: {},
            resources: {},
            prompts: {},
          },
        });
      }
      case 'ping':
        return this.success(id, {});
      case 'notifications/initialized':
        // JSON-RPC notification: no response payload should be emitted.
        return undefined;
      case 'tools/list':
        return this.success(id, await this.listToolsForAuth(auth));
      case 'tools/call': {
        const parsed = toolsCallParamsSchema.safeParse(payload.params ?? {});
        if (!parsed.success) {
          return this.error(id, MCP_ERROR_CODES.INVALID_PARAMS, 'Invalid tools/call params');
        }
        const result = await this.registry.callTool({
          name: parsed.data.name,
          args: parsed.data.arguments ?? {},
          auth,
        });
        return this.success(id, result);
      }
      case 'resources/list':
        return this.success(id, this.registry.listResources());
      case 'resources/templates/list':
        return this.success(id, this.registry.listResourceTemplates());
      case 'resources/read': {
        const parsed = resourcesReadParamsSchema.safeParse(payload.params ?? {});
        if (!parsed.success) {
          return this.error(id, MCP_ERROR_CODES.INVALID_PARAMS, 'Invalid resources/read params');
        }
        return this.success(id, this.registry.readResource(parsed.data.uri));
      }
      case 'prompts/list':
        return this.success(id, this.registry.listPrompts());
      case 'prompts/get': {
        const parsed = promptsGetParamsSchema.safeParse(payload.params ?? {});
        if (!parsed.success) {
          return this.error(id, MCP_ERROR_CODES.INVALID_PARAMS, 'Invalid prompts/get params');
        }
        return this.success(id, this.registry.getPrompt(parsed.data.name, parsed.data.arguments));
      }
      default:
        return this.error(id, MCP_ERROR_CODES.METHOD_NOT_FOUND, 'Method not found');
    }
  }

  private success(id: string | number | null, result: Record<string, unknown>) {
    return {
      jsonrpc: '2.0',
      id,
      result,
    } as const;
  }

  private error(
    id: string | number | null,
    code: number,
    message: string,
    data?: Record<string, unknown>,
  ) {
    return {
      jsonrpc: '2.0',
      id,
      error: {
        code,
        message,
        ...(data ? { data } : {}),
      },
    } as const;
  }

  private getRequestId(request: Request): string {
    const incoming = request.headers['x-request-id'];
    if (typeof incoming === 'string' && incoming.trim().length > 0) return incoming;
    if (Array.isArray(incoming) && incoming[0]) return incoming[0];
    return `mcp_${randomUUID()}`;
  }

  private mapPosthogRequirementException(
    error: unknown,
  ): { message: string; data: Record<string, unknown> } | null {
    const message =
      error instanceof BadRequestException
        ? this.extractBadRequestMessage(error)
        : error instanceof Error
          ? error.message
          : null;
    if (!message) return null;

    if (/reconnect posthog/i.test(message) || /reconnect posthog to finish setup/i.test(message)) {
      return {
        message,
        data: {
          code: 'MCP_RECONNECT_REQUIRED',
          type: 'connect_prompt',
          notConnected: true,
          integrationType: 'posthog',
          integrationName: 'PostHog',
          reason: 'reconnect_required',
          requiredAction: 'reconnect',
          message:
            'I can help with that, but PostHog needs to be reconnected. Reconnect it and I\'ll continue.',
        },
      };
    }
    if (
      /select (a )?posthog project/i.test(message) ||
      /select a project from your connected posthog account/i.test(message)
    ) {
      return {
        message,
        data: {
          code: 'MCP_PROJECT_REQUIRED',
          type: 'connect_prompt',
          notConnected: true,
          integrationType: 'posthog',
          integrationName: 'PostHog',
          reason: 'setup_required',
          requiredAction: 'select_project',
          message:
            'I can help with that, but I need a PostHog project selected first. Pick one and I\'ll continue.',
        },
      };
    }
    if (/posthog is not connected/i.test(message)) {
      return {
        message,
        data: {
          code: 'MCP_NOT_CONNECTED',
          type: 'connect_prompt',
          notConnected: true,
          integrationType: 'posthog',
          integrationName: 'PostHog',
          reason: 'not_connected',
          requiredAction: 'connect',
          message:
            'I can help with that, but PostHog isn\'t connected yet. Connect it and I\'ll continue.',
        },
      };
    }
    return null;
  }

  private extractBadRequestMessage(error: BadRequestException): string | null {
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

  private extractToolName(params: Record<string, unknown> | undefined): string | undefined {
    if (!params) return undefined;
    const name = params['name'];
    return typeof name === 'string' ? name : undefined;
  }

  private async listToolsForAuth(auth: McpAuthContext) {
    const listing = await this.registry.listToolsForAuth(auth);
    return {
      ...listing,
      tools: this.analytics.prepareMcpTools(listing.tools),
    };
  }

  private prepareToolCallForDispatch(payload: McpJsonRpcRequest): McpJsonRpcRequest {
    if (payload.method !== 'tools/call') return payload;

    const toolName = this.extractToolName(payload.params);
    if (!toolName) return payload;
    const args =
      payload.params?.['arguments'] && typeof payload.params['arguments'] === 'object'
        ? (payload.params['arguments'] as Record<string, unknown>)
        : undefined;
    const prepared = this.analytics.prepareMcpToolCall(toolName, args);

    return {
      ...payload,
      params: {
        ...payload.params,
        ...(prepared.args ? { arguments: prepared.args } : {}),
      },
    };
  }

  private capturePosthogMcpAnalytics(input: {
    requestId: string;
    payload: McpJsonRpcRequest;
    response: ReturnType<McpController['success']> | ReturnType<McpController['error']> | undefined;
    auth: McpAuthContext;
    latencyMs: number;
  }): void {
    const { requestId, payload, response, auth, latencyMs } = input;
    const result = response && 'result' in response ? response.result : undefined;
    const error = response && 'error' in response ? response.error : undefined;
    const common = {
      distinctId: auth.userId,
      groups: { organization: auth.organizationId },
      properties: {
        requestId,
        mcpMethod: payload.method,
        ...(auth.clientId ? { clientId: auth.clientId } : {}),
        ...(auth.authFlow ? { authFlow: auth.authFlow } : {}),
      },
    };

    if (payload.method === 'initialize') {
      const initialize = initializeParamsSchema.safeParse(payload.params);
      const clientInfo = initialize.success ? initialize.data?.clientInfo : undefined;
      const protocolVersion =
        result && typeof result['protocolVersion'] === 'string'
          ? result['protocolVersion']
          : initialize.success
            ? initialize.data?.protocolVersion
            : undefined;

      this.analytics.captureMcpInitialize({
        ...common,
        protocolVersion,
        clientName: clientInfo?.name,
        clientVersion: clientInfo?.version,
        parameters: this.redactSensitive(payload.params),
        response: this.redactSensitive(result ?? error),
        durationMs: latencyMs,
      });
      return;
    }

    if (payload.method === 'tools/list') {
      const tools = result && Array.isArray(result['tools']) ? result['tools'] : [];
      const toolNames = tools.flatMap((tool) => {
        if (!tool || typeof tool !== 'object') return [];
        const name = (tool as Record<string, unknown>)['name'];
        return typeof name === 'string' ? [name] : [];
      });

      this.analytics.captureMcpToolsList({
        ...common,
        toolNames,
        parameters: this.redactSensitive(payload.params),
        response: this.redactSensitive(result ?? error),
        durationMs: latencyMs,
        isError: Boolean(error),
        error,
        errorType: this.mcpErrorType(error?.code),
      });
      return;
    }

    if (payload.method !== 'tools/call') return;

    const toolName = this.extractToolName(payload.params) ?? 'unknown';
    const toolArgs =
      payload.params?.['arguments'] && typeof payload.params['arguments'] === 'object'
        ? (payload.params['arguments'] as Record<string, unknown>)
        : undefined;
    const prepared = this.analytics.prepareMcpToolCall(toolName, toolArgs);

    this.analytics.captureMcpToolCall({
      ...common,
      toolName,
      intent: prepared.intent,
      intentSource: prepared.intentSource,
      parameters: this.redactSensitive(prepared.args),
      response: this.redactSensitive(result ?? error),
      durationMs: latencyMs,
      isError: Boolean(error),
      error,
      errorType: this.mcpErrorType(error?.code),
    });
  }

  private mcpErrorType(errorCode: number | undefined): string | undefined {
    switch (errorCode) {
      case undefined:
        return undefined;
      case MCP_ERROR_CODES.INVALID_REQUEST:
      case MCP_ERROR_CODES.INVALID_PARAMS:
      case MCP_ERROR_CODES.METHOD_NOT_FOUND:
        return 'validation';
      case MCP_ERROR_CODES.UNAUTHENTICATED:
      case MCP_ERROR_CODES.FORBIDDEN_SCOPE:
        return 'permission';
      case MCP_ERROR_CODES.NOT_FOUND:
        return 'not_found';
      case MCP_ERROR_CODES.UPSTREAM_ERROR:
        return 'upstream';
      default:
        return 'internal';
    }
  }

  private integrationName(provider: string): string {
    switch (provider) {
      case 'google_calendar':
        return 'Google Calendar';
      case 'outlook_calendar':
        return 'Outlook Calendar';
      case 'caldav_calendar':
        return 'iCloud / CalDAV Calendar';
      case 'calendly':
        return 'Calendly';
      case 'calcom':
        return 'Cal.com';
      case 'linear':
        return 'Linear';
      case 'jira':
        return 'Jira';
      case 'slack':
        return 'Slack';
      case 'vercel':
        return 'Vercel';
      case 'github':
        return 'GitHub';
      case 'posthog':
        return 'PostHog';
      default:
        return 'this integration';
    }
  }

  private summarizeArgs(
    params: Record<string, unknown> | undefined,
  ): Record<string, unknown> | undefined {
    if (!params || typeof params !== 'object') return undefined;
    return this.redactSensitive(params) as Record<string, unknown>;
  }

  private buildAuditMetadata(
    tokenId: string,
    params: Record<string, unknown> | undefined,
    response: ReturnType<McpController['success']> | ReturnType<McpController['error']> | undefined,
  ): Record<string, unknown> {
    const metadata: Record<string, unknown> = { tokenId };
    const toolInput = this.extractToolInputMetadata(params);
    const toolResult = this.extractToolResultMetadata(response);

    for (const [key, value] of Object.entries({ ...toolInput, ...toolResult })) {
      if (value !== undefined) {
        metadata[key] = value;
      }
    }

    return metadata;
  }

  private extractToolInputMetadata(
    params: Record<string, unknown> | undefined,
  ): Record<string, unknown> | undefined {
    if (!params) return undefined;

    const toolName = typeof params['name'] === 'string' ? params['name'] : undefined;
    const toolArgs =
      params['arguments'] && typeof params['arguments'] === 'object'
        ? (params['arguments'] as Record<string, unknown>)
        : undefined;

    if (!toolName || !toolArgs) return undefined;

    const meetingId = typeof toolArgs['meetingId'] === 'string' ? toolArgs['meetingId'] : undefined;
    const sourceSnippetIds = Array.isArray(toolArgs['sourceSnippetIds'])
      ? toolArgs['sourceSnippetIds']
      : undefined;

    return {
      meetingId,
      transcriptPagingUsed: toolName === 'meeting.get_transcript' ? true : undefined,
      snippetCount: sourceSnippetIds?.length,
    };
  }

  private extractToolResultMetadata(
    response: ReturnType<McpController['success']> | ReturnType<McpController['error']> | undefined,
  ): Record<string, unknown> | undefined {
    if (!response) return undefined;
    if (!('result' in response)) return undefined;
    const result = response.result;
    if (!result || typeof result !== 'object' || !('data' in result)) return undefined;

    const data = result.data;
    if (!data || typeof data !== 'object') return undefined;
    const diagnostics =
      'diagnostics' in data && data.diagnostics && typeof data.diagnostics === 'object'
        ? (data.diagnostics as Record<string, unknown>)
        : undefined;
    if (!diagnostics) return undefined;

    return {
      meetingId:
        typeof diagnostics['meetingId'] === 'string' ? diagnostics['meetingId'] : undefined,
      snippetCount:
        typeof diagnostics['snippetCount'] === 'number' ? diagnostics['snippetCount'] : undefined,
      transcriptPagingUsed:
        typeof diagnostics['transcriptPagingUsed'] === 'boolean'
          ? diagnostics['transcriptPagingUsed']
          : undefined,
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
