import { BadRequestException, Body, Controller, Post, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { randomUUID } from 'crypto';
import { Public } from '@/common/decorators/public.decorator';
import {
  mcpJsonRpcRequestSchema,
  promptsGetParamsSchema,
  resourcesReadParamsSchema,
  toolsCallParamsSchema,
} from './mcp.schemas';
import { McpAuthGuard } from './mcp-auth.guard';
import { McpRegistryService } from './mcp-registry.service';
import { MCP_ERROR_CODES, type McpAuthContext, type McpJsonRpcRequest } from './mcp.types';
import { McpAuditService } from './mcp-audit.service';

type McpRequest = Request & { mcpAuth?: McpAuthContext };
const MAX_RESULT_BYTES = 1_000_000;

@Controller('api/mcp')
export class McpController {
  constructor(
    private readonly registry: McpRegistryService,
    private readonly audit: McpAuditService,
  ) {}

  @Post()
  @Public()
  @UseGuards(McpAuthGuard)
  async handle(@Req() request: McpRequest, @Body() body: unknown) {
    const startedAt = Date.now();
    const requestId = this.getRequestId(request);

    const parsed = mcpJsonRpcRequestSchema.safeParse(body);
    if (!parsed.success) {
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

    const auth = request.mcpAuth;
    if (!auth) {
      return this.error(parsed.data.id, MCP_ERROR_CODES.UNAUTHENTICATED, 'Unauthenticated');
    }

    let response;
    try {
      response = await this.dispatch(parsed.data, auth);
    } catch (error) {
      response = this.error(
        parsed.data.id,
        MCP_ERROR_CODES.INTERNAL_ERROR,
        error instanceof Error ? error.message : 'Unexpected MCP error',
      );
    }

    const resultSizeBytes = Buffer.byteLength(JSON.stringify(response), 'utf8');
    if (resultSizeBytes > MAX_RESULT_BYTES) {
      response = this.error(
        parsed.data.id,
        MCP_ERROR_CODES.INTERNAL_ERROR,
        'MCP result exceeded maximum response size',
      );
    }

    await this.audit.log({
      requestId,
      method: parsed.data.method,
      toolName: parsed.data.method === 'tools/call' ? this.extractToolName(parsed.data.params) : undefined,
      status: 'error' in response ? 'error' : 'success',
      errorCode: 'error' in response ? String(response.error.code) : undefined,
      latencyMs: Date.now() - startedAt,
      resultSizeBytes: Buffer.byteLength(JSON.stringify(response), 'utf8'),
      organizationId: auth.organizationId,
      userId: auth.userId,
      metadata: {
        tokenId: auth.tokenId,
      },
    });

    return response;
  }

  private async dispatch(payload: McpJsonRpcRequest, auth: McpAuthContext) {
    switch (payload.method) {
      case 'tools/list':
        return this.success(payload.id, this.registry.listTools());
      case 'tools/call': {
        const parsed = toolsCallParamsSchema.safeParse(payload.params ?? {});
        if (!parsed.success) {
          return this.error(payload.id, MCP_ERROR_CODES.INVALID_PARAMS, 'Invalid tools/call params');
        }
        const result = await this.registry.callTool({
          name: parsed.data.name,
          args: parsed.data.arguments ?? {},
          auth,
        });
        return this.success(payload.id, result);
      }
      case 'resources/list':
        return this.success(payload.id, this.registry.listResources());
      case 'resources/read': {
        const parsed = resourcesReadParamsSchema.safeParse(payload.params ?? {});
        if (!parsed.success) {
          return this.error(
            payload.id,
            MCP_ERROR_CODES.INVALID_PARAMS,
            'Invalid resources/read params',
          );
        }
        return this.success(payload.id, this.registry.readResource(parsed.data.uri));
      }
      case 'prompts/list':
        return this.success(payload.id, this.registry.listPrompts());
      case 'prompts/get': {
        const parsed = promptsGetParamsSchema.safeParse(payload.params ?? {});
        if (!parsed.success) {
          return this.error(payload.id, MCP_ERROR_CODES.INVALID_PARAMS, 'Invalid prompts/get params');
        }
        return this.success(
          payload.id,
          this.registry.getPrompt(parsed.data.name, parsed.data.arguments),
        );
      }
      default:
        return this.error(payload.id, MCP_ERROR_CODES.METHOD_NOT_FOUND, 'Method not found');
    }
  }

  private success(id: string | number | null, result: Record<string, unknown>) {
    return {
      jsonrpc: '2.0',
      id,
      result,
    } as const;
  }

  private error(id: string | number | null, code: number, message: string) {
    return {
      jsonrpc: '2.0',
      id,
      error: {
        code,
        message,
      },
    } as const;
  }

  private getRequestId(request: Request): string {
    const incoming = request.headers['x-request-id'];
    if (typeof incoming === 'string' && incoming.trim().length > 0) return incoming;
    if (Array.isArray(incoming) && incoming[0]) return incoming[0];
    return `mcp_${randomUUID()}`;
  }

  private extractToolName(params: Record<string, unknown> | undefined): string | undefined {
    if (!params) return undefined;
    const name = params['name'];
    return typeof name === 'string' ? name : undefined;
  }
}
