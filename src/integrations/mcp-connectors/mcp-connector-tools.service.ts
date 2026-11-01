import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@/core/config/config.service';
import type { McpConnectorProviderDefinition } from './mcp-connector-providers';
import { McpConnectorsService } from './mcp-connectors.service';
import {
  callRemoteTool,
  listRemoteTools,
  RemoteMcpHttpError,
  type RemoteMcpNetworkPolicy,
  type RemoteMcpTool,
} from './remote-mcp.client';

const MAX_CACHE_ENTRIES = 5_000;
/**
 * MCP responses may be read up to this many times MCP_CONNECTORS_RESULT_MAX_BYTES,
 * so a result a little over the limit (or wrapped in SSE framing) is still
 * truncated by capSize rather than refused.
 */
const RPC_BODY_HEADROOM = 4;

export interface McpConnectorTool {
  provider: McpConnectorProviderDefinition;
  upstreamName: string;
  /** `<provider>.<upstream tool>` as exposed to agents. */
  name: string;
  /** True only when the remote server marks the tool `readOnlyHint: true`. */
  readOnly: boolean;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations: Record<string, unknown>;
}

/**
 * Exposes the tools of each remote MCP server a user connected, namespaced
 * `<provider>.<tool>`, and proxies calls with that user's token. tools/list is
 * cached per user+provider for MCP_CONNECTORS_TOOLS_CACHE_TTL_MS.
 */
@Injectable()
export class McpConnectorToolsService {
  private readonly logger = new Logger(McpConnectorToolsService.name);
  private readonly cache = new Map<string, { expiresAt: number; tools: McpConnectorTool[] }>();
  private readonly cacheTtlMs: number;
  private readonly maxResultBytes: number;

  constructor(
    private readonly config: ConfigService,
    private readonly connectors: McpConnectorsService,
  ) {
    this.cacheTtlMs = this.config.get('MCP_CONNECTORS_TOOLS_CACHE_TTL_MS') ?? 300_000;
    this.maxResultBytes = this.config.get('MCP_CONNECTORS_RESULT_MAX_BYTES') ?? 500_000;
    this.connectors.onConnectionChanged((userId, provider) => this.invalidate(userId, provider));
  }

  listProviders(): readonly McpConnectorProviderDefinition[] {
    return this.connectors.listProviders();
  }

  /** Maps `linear.create_issue` to its provider and upstream name; null for other names. */
  resolveName(
    name: string,
  ): { provider: McpConnectorProviderDefinition; upstreamName: string } | null {
    const dot = name.indexOf('.');
    if (dot <= 0) return null;
    const provider = this.connectors.getProvider(name.slice(0, dot));
    const upstreamName = name.slice(dot + 1);
    return provider && upstreamName ? { provider, upstreamName } : null;
  }

  /** Tools from every provider the user connected. A failing provider is skipped, not fatal. */
  async listToolsForUser(userId: string): Promise<McpConnectorTool[]> {
    const providers = await this.connectors.getConnectedProviders(userId);
    const lists = await Promise.all(
      providers.map((provider) =>
        this.getProviderTools(userId, provider).catch((error) => {
          this.logger.warn(
            `Listing ${provider.displayName} MCP tools for user ${userId} failed: ${String(error)}`,
          );
          return [] as McpConnectorTool[];
        }),
      ),
    );
    return lists.flat();
  }

  async findTool(
    userId: string,
    provider: McpConnectorProviderDefinition,
    upstreamName: string,
  ): Promise<McpConnectorTool | undefined> {
    const tools = await this.getProviderTools(userId, provider);
    return tools.find((tool) => tool.upstreamName === upstreamName);
  }

  async getProviderTools(
    userId: string,
    provider: McpConnectorProviderDefinition,
  ): Promise<McpConnectorTool[]> {
    const key = this.cacheKey(userId, provider.id);
    const cached = this.cache.get(key);
    if (cached && cached.expiresAt > Date.now()) return cached.tools;

    const remoteTools = await this.withToken(userId, provider, (accessToken) =>
      listRemoteTools({ serverUrl: provider.serverUrl, accessToken, policy: this.rpcPolicy() }),
    );
    const tools = remoteTools.map((tool) => this.toConnectorTool(provider, tool));

    if (this.cacheTtlMs > 0) {
      if (this.cache.size >= MAX_CACHE_ENTRIES) {
        const oldest = this.cache.keys().next().value;
        if (oldest !== undefined) this.cache.delete(oldest);
      }
      this.cache.set(key, { expiresAt: Date.now() + this.cacheTtlMs, tools });
    }
    return tools;
  }

  /**
   * Proxies tools/call to the remote server. The upstream CallToolResult
   * passes through unchanged unless it exceeds MCP_CONNECTORS_RESULT_MAX_BYTES.
   */
  async callTool(
    userId: string,
    provider: McpConnectorProviderDefinition,
    upstreamName: string,
    args: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    const result = await this.withToken(userId, provider, (accessToken) =>
      callRemoteTool(
        { serverUrl: provider.serverUrl, accessToken, policy: this.rpcPolicy() },
        upstreamName,
        args,
      ),
    );
    return this.capSize(result);
  }

  invalidate(userId: string, provider?: string): void {
    if (provider) {
      this.cache.delete(this.cacheKey(userId, provider));
      return;
    }
    for (const key of this.cache.keys()) {
      if (key.startsWith(`${userId}:`)) this.cache.delete(key);
    }
  }

  private rpcPolicy(): RemoteMcpNetworkPolicy {
    return {
      ...this.connectors.networkPolicy,
      maxResponseBytes: this.maxResultBytes * RPC_BODY_HEADROOM,
    };
  }

  /** Runs `run` with the user's token, refreshing and retrying once on HTTP 401. */
  private async withToken<T>(
    userId: string,
    provider: McpConnectorProviderDefinition,
    run: (accessToken: string) => Promise<T>,
  ): Promise<T> {
    const token = await this.connectors.getAccessToken(userId, provider);
    try {
      return await run(token);
    } catch (error) {
      if (!(error instanceof RemoteMcpHttpError) || error.status !== 401) throw error;
      const refreshed = await this.connectors.getAccessToken(userId, provider, {
        forceRefresh: true,
      });
      return run(refreshed);
    }
  }

  private toConnectorTool(
    provider: McpConnectorProviderDefinition,
    tool: RemoteMcpTool,
  ): McpConnectorTool {
    const readOnly = tool.annotations?.readOnlyHint === true;
    const description = tool.description?.trim() || tool.title || tool.name;
    return {
      provider,
      upstreamName: tool.name,
      name: `${provider.id}.${tool.name}`,
      readOnly,
      description: `[${provider.displayName}] ${description}`,
      inputSchema:
        tool.inputSchema && typeof tool.inputSchema === 'object'
          ? tool.inputSchema
          : { type: 'object', properties: {} },
      annotations: {
        ...(tool.annotations ?? {}),
        title: tool.annotations?.title ?? tool.title ?? `${provider.displayName}: ${tool.name}`,
        readOnlyHint: readOnly,
      },
    };
  }

  private capSize(result: Record<string, unknown>): Record<string, unknown> {
    const json = JSON.stringify(result);
    if (Buffer.byteLength(json, 'utf8') <= this.maxResultBytes) return result;

    const text = (Array.isArray(result.content) ? result.content : [])
      .map((part) =>
        part && typeof part === 'object' && typeof (part as { text?: unknown }).text === 'string'
          ? (part as { text: string }).text
          : '',
      )
      .join('\n');
    const preview = Buffer.from(text || json, 'utf8')
      .subarray(0, this.maxResultBytes)
      .toString('utf8');
    return {
      content: [{ type: 'text', text: preview }],
      isError: result.isError === true,
      data: { truncated: true, maxBytes: this.maxResultBytes },
    };
  }

  private cacheKey(userId: string, provider: string): string {
    return `${userId}:${provider}`;
  }
}
