import { DOCUMENT_CONTEXT_SERVICE } from '@/product/documents/documents.tokens';
import type { DocumentsService } from '@/product/documents/documents.service';
import { Injectable, Logger, Optional, HttpException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { ConfigService } from '@/core/config/config.service';
import {
  ROUTE_REGISTRY,
  type IRouteRegistry,
} from '@/edge/routing/interfaces/route-registry.interface';
import { Inject } from '@nestjs/common';
import type { RequestUser } from '@/identity/session/types';
import { RetrievalService } from '@/intelligence/retrieval/retrieval.service';
import {
  RETRIEVAL_DEFAULTS,
  type RetrievalSearchRequest,
  type RetrievalSearchResponse,
} from '@/intelligence/retrieval/retrieval.types';
import type { IBackendProxy } from '../interfaces/backend-proxy.interface';
import type { ProxyContext } from '../types';
import {
  INTERNAL_CONTEXT_HEADER,
  INTERNAL_CONTEXT_TTL_MS,
  buildCaptureContextBinding,
  signInternalContext,
} from '../internal-context';
import { safeRequestPath } from '@/core/common/utils/safe-request-path';

// SSE streaming timeout (5 minutes for long-running AI responses)
const SSE_TIMEOUT = 5 * 60 * 1000;
// Chat runs can drive the desktop browser and wait on the user's fill review,
// or generate a file (chat artifacts) for several minutes.
const CHAT_STREAM_SSE_TIMEOUT = 15 * 60 * 1000;
const CHAT_STREAM_PATH = /^\/api\/chat\/stream$/i;
const LONG_CHAT_STREAM_PATH = /^\/api\/chat\/(?:stream|agent-stream)$/i;
const QA_STREAM_PATH = /^\/api\/meetings\/([^/]+)\/qa\/stream$/i;
const STANDARD_PROXY_MAX_ATTEMPTS = 2;
const FALLBACK_PROXY_MAX_ATTEMPTS = 1;

const FALLBACK_ORDER = [
  'meeting_transcript_summary_search',
  'recent_decisions_actions',
  'tasks_linear_context',
  'feedback_insights_recommendations',
] as const;

const TOOL_OPERATION_KEYWORDS = [
  // Vercel
  'vercel',
  'deploy',
  'deployment',
  'deployment status',
  'latest deployment',
  'latest deploy',
  'build log',
  'runtime log',
  'runtime logs',
  'runtime',
  'logs',
  'log',
  'incident',
  'incidents',
  'error spike',
  '5xx',
  '500',
  'cost driver',
  'cost drivers',
  'billing',
  'spend',
  'usage',
  'finops',
  'prod 500',
  'production 500',
  // Linear / tasking
  'linear',
  'issue',
  'task',
  'ticket',
  // Slack
  'slack',
  'channel',
  'thread',
  // Google integrations
  'gmail',
  'calendar',
  'email',
] as const;

@Injectable()
export class HttpProxyService implements IBackendProxy {
  private readonly logger = new Logger(HttpProxyService.name);

  constructor(
    private readonly configService: ConfigService,
    private readonly retrievalService: RetrievalService,
    @Inject(ROUTE_REGISTRY)
    private readonly routeRegistry: IRouteRegistry,
    @Optional() @Inject(DOCUMENT_CONTEXT_SERVICE) private readonly documents?: DocumentsService,
  ) {}

  async proxyRequest(context: ProxyContext): Promise<void> {
    const {
      request,
      response,
      requestId,
      userId,
      organizationId,
      userEmail,
      userName,
      organizationName,
      userRole,
      userPermissions,
    } = context;

    const routeMatch = this.routeRegistry.getRouteMatch(request.path);
    const safePath = safeRequestPath(request.url);
    // Strip /api prefix - backend services don't use it
    const backendPath = request.url.replace(/^\/api/, '');
    const targetUrl = `${routeMatch.backendUrl}${backendPath}`;
    const fallbackTargetUrl = this.getRailwayPublicFallbackTargetUrl(
      routeMatch.service,
      targetUrl,
      backendPath,
    );

    const headers: Record<string, string> = {
      ...this.getForwardedHeaders(request),
      'X-Request-ID': requestId,
    };

    const internalContextHeader = this.buildSignedInternalContextHeader(
      context,
      routeMatch.service,
    );
    if (internalContextHeader) {
      headers[INTERNAL_CONTEXT_HEADER] = internalContextHeader;
    }

    if (userId) {
      headers['X-User-ID'] = userId;
    }

    if (organizationId) {
      headers['X-Organization-ID'] = organizationId;
    }

    if (userEmail) {
      headers['X-User-Email'] = userEmail;
    }

    if (userName) {
      headers['X-User-Name'] = userName;
    }

    if (organizationName) {
      headers['X-Organization-Name'] = organizationName;
    }

    if (userRole) {
      headers['X-User-Role'] = userRole;
    }

    if (userPermissions) {
      headers['X-User-Permissions'] = userPermissions;
    }

    this.logger.debug(
      `Proxying ${request.method} ${safePath} to ${routeMatch.service}; authenticated=${Boolean(userId && organizationId)}`,
    );

    // Use SSE streaming for SSE handler type
    if (routeMatch.handlerType === 'sse') {
      return this.proxySSERequest(context, targetUrl, headers);
    }

    try {
      // Use raw body for webhooks to preserve exact bytes for signature verification
      const requestBody = this.getRequestBody(request, routeMatch.handlerType);

      const proxyResponse = await this.fetchStandardProxyResponse({
        targetUrl,
        fallbackTargetUrl,
        sourcePath: request.url,
        method: request.method,
        headers,
        body: this.shouldIncludeBody(request.method) ? requestBody : undefined,
        timeoutMs: routeMatch.timeout,
      });

      response.status(proxyResponse.status);

      proxyResponse.headers.forEach((value, key) => {
        if (this.shouldForwardResponseHeader(key)) {
          response.setHeader(key, value);
        }
      });

      const responseBody = await proxyResponse.text();
      response.send(responseBody);
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') {
        this.logger.error(`Request timeout for ${safePath}`);
        response.setHeader('x-request-id', requestId);
        response.status(504).json({
          success: false,
          error: {
            code: 'GATEWAY_TIMEOUT',
            message: 'Backend service timeout',
          },
          requestId,
          timestamp: new Date().toISOString(),
          path: safePath,
        });
      } else {
        this.logger.error(`Proxy error for ${safePath}`, error);
        response.setHeader('x-request-id', requestId);
        response.status(502).json({
          success: false,
          error: {
            code: 'BAD_GATEWAY',
            message: 'Failed to connect to backend service',
          },
          requestId,
          timestamp: new Date().toISOString(),
          path: safePath,
        });
      }
    }
  }

  private async fetchStandardProxyResponse(input: {
    targetUrl: string;
    fallbackTargetUrl?: string;
    sourcePath: string;
    method: string;
    headers: Record<string, string>;
    body?: BodyInit;
    timeoutMs: number;
  }): Promise<Response> {
    let lastError: unknown;

    for (let attempt = 1; attempt <= STANDARD_PROXY_MAX_ATTEMPTS; attempt += 1) {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), input.timeoutMs);

      try {
        return await fetch(input.targetUrl, {
          method: input.method,
          headers: input.headers,
          body: input.body,
          redirect: 'manual',
          signal: controller.signal,
        });
      } catch (error) {
        lastError = error;
        const retryableClosedSocket = this.isRetryableClosedSocketError(error, input.method);

        if (retryableClosedSocket) {
          if (attempt < STANDARD_PROXY_MAX_ATTEMPTS) {
            this.logger.warn(
              `Retrying ${input.method.toUpperCase()} ${input.sourcePath} after upstream socket closed before request write`,
            );
            continue;
          }
          break;
        }

        throw error;
      } finally {
        clearTimeout(timeoutId);
      }
    }

    if (input.fallbackTargetUrl && this.isRetryableClosedSocketError(lastError, input.method)) {
      this.logger.warn(
        `Falling back to public Railway URL for ${input.method.toUpperCase()} ${input.sourcePath} after private upstream socket closed before request write`,
      );

      for (let attempt = 1; attempt <= FALLBACK_PROXY_MAX_ATTEMPTS; attempt += 1) {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), input.timeoutMs);

        try {
          return await fetch(input.fallbackTargetUrl, {
            method: input.method,
            headers: input.headers,
            body: input.body,
            redirect: 'manual',
            signal: controller.signal,
          });
        } catch (error) {
          lastError = error;
          throw error;
        } finally {
          clearTimeout(timeoutId);
        }
      }
    }

    throw lastError;
  }

  private getRailwayPublicFallbackTargetUrl(
    service: 'meeting' | 'task' | 'communication',
    targetUrl: string,
    backendPath: string,
  ): string | undefined {
    const parsedTarget = this.tryParseUrl(targetUrl);
    if (!parsedTarget || !parsedTarget.hostname.endsWith('.railway.internal')) {
      return undefined;
    }

    const publicHost = this.getRailwayPublicHostForService(service);
    if (!publicHost) {
      return undefined;
    }

    return `${publicHost}${backendPath}`;
  }

  private getRailwayPublicHostForService(
    service: 'meeting' | 'task' | 'communication',
  ): string | undefined {
    const envKeyByService = {
      meeting: 'RAILWAY_SERVICE_COLLABUTE_MEETING_SERVICE_URL',
      task: 'RAILWAY_SERVICE_COLLABUTE_TASK_MANAGEMENT_SERVICE_URL',
      communication: 'RAILWAY_SERVICE_COLLABUTE_COMMUNICATION_SERVICE_URL',
    } as const;

    const host = process.env[envKeyByService[service]];
    if (!host) {
      return undefined;
    }

    return /^https?:\/\//i.test(host) ? host : `https://${host}`;
  }

  private tryParseUrl(value: string): URL | undefined {
    try {
      return new URL(value);
    } catch {
      return undefined;
    }
  }

  private isRetryableClosedSocketError(error: unknown, method: string): boolean {
    const details = this.getSocketErrorDetails(error);

    if (details.code !== 'UND_ERR_SOCKET') {
      return false;
    }

    if (details.bytesWritten === 0) {
      return true;
    }

    return details.bytesWritten === undefined && this.isIdempotentMethod(method);
  }

  private getSocketErrorDetails(error: unknown): {
    code?: string;
    bytesWritten?: number;
  } {
    const candidate = error as {
      code?: unknown;
      socket?: { bytesWritten?: unknown };
      cause?: {
        code?: unknown;
        socket?: { bytesWritten?: unknown };
      };
    };

    const code =
      typeof candidate.code === 'string'
        ? candidate.code
        : typeof candidate.cause?.code === 'string'
          ? candidate.cause.code
          : undefined;
    const socket = candidate.socket ?? candidate.cause?.socket;
    const bytesWritten = typeof socket?.bytesWritten === 'number' ? socket.bytesWritten : undefined;

    return { code, bytesWritten };
  }

  private isIdempotentMethod(method: string): boolean {
    return ['GET', 'HEAD', 'OPTIONS'].includes(method.toUpperCase());
  }

  /**
   * Proxy SSE (Server-Sent Events) requests with streaming support
   */
  private async proxySSERequest(
    context: ProxyContext,
    targetUrl: string,
    headers: Record<string, string>,
  ): Promise<void> {
    const { request, response } = context;
    const safePath = safeRequestPath(request.url);

    this.logger.debug(`SSE proxy request for ${safePath}`);

    const controller = new AbortController();
    let timedOut = false;
    let clientDisconnected = false;
    let sawTerminalEvent = false;
    let sseLineBuffer = '';
    const timeoutId = setTimeout(() => {
      timedOut = true;
      controller.abort(new Error('SSE stream timeout'));
    }, LONG_CHAT_STREAM_PATH.test(request.path) ? CHAT_STREAM_SSE_TIMEOUT : SSE_TIMEOUT);
    const handleClientDisconnect = () => {
      if (response.writableEnded) return;
      clientDisconnected = true;
      controller.abort(new Error('SSE client disconnected'));
    };
    response.once('close', handleClientDisconnect);

    try {
      // Retrieval preflight is intentionally disabled for chat SSE flows.
      // Let downstream services own routing/disambiguation without gateway interception.
      const preflight: Awaited<ReturnType<HttpProxyService['runChatQaRetrievalPreflight']>> = null;
      const requestBody = this.documents && CHAT_STREAM_PATH.test(request.path) && context.organizationId && context.userId
        ? await this.documents.augment({ userId: context.userId, organizationId: context.organizationId, role: context.userRole }, request.body ?? {})
        : request.body;

      const proxyResponse = await fetch(targetUrl, {
        method: request.method,
        headers: {
          ...headers,
          Accept: 'text/event-stream',
        },
        body: this.shouldIncludeBody(request.method) ? JSON.stringify(requestBody) : undefined,
        signal: controller.signal,
      });

      // Set SSE headers
      response.status(proxyResponse.status);
      response.setHeader('Content-Type', 'text/event-stream');
      response.setHeader('Cache-Control', 'no-cache');
      response.setHeader('Connection', 'keep-alive');
      response.setHeader('X-Accel-Buffering', 'no');

      // Forward rate limit headers if present
      const rateLimitHeader = proxyResponse.headers.get('X-RateLimit-Remaining');
      if (rateLimitHeader) {
        response.setHeader('X-RateLimit-Remaining', rateLimitHeader);
      }

      // Flush headers immediately so client knows connection is streaming
      if (typeof (response as { flushHeaders?: () => void }).flushHeaders === 'function') {
        (response as { flushHeaders: () => void }).flushHeaders();
      }

      // Disable Nagle on the client-facing socket. Without this, small SSE
      // chunks (LLM tokens, often 1–10 chars) sit in the kernel buffer up to
      // ~200ms while Nagle waits for more data. The result for the client is
      // a whole reply arriving in one burst at the end instead of streaming.
      // Express's `res.flush` does not exist here (no compression middleware
      // adds it), so the socket-level fix is required.
      const responseSocket = (response as { socket?: { setNoDelay?: (v: boolean) => void } })
        .socket;
      responseSocket?.setNoDelay?.(true);

      if (preflight) {
        this.emitRetrievalMetadataEvents(response, preflight);
      }

      // Check if response body exists and is streamable
      if (!proxyResponse.body) {
        this.logger.error('SSE response has no body');
        this.writeSseTerminalError(
          response,
          'The AI response ended unexpectedly. Please try again.',
        );
        response.end();
        return;
      }

      // Stream the response
      const reader = proxyResponse.body.getReader();
      const decoder = new TextDecoder();

      try {
        while (true) {
          const { done, value } = await reader.read();

          if (done) {
            this.logger.debug('SSE stream completed');
            if (!sawTerminalEvent && !clientDisconnected) {
              this.logger.error('SSE upstream ended without a terminal event');
              this.writeSseTerminalError(
                response,
                'The AI response ended unexpectedly. Please try again.',
              );
            }
            break;
          }

          const chunk = decoder.decode(value, { stream: true });
          sseLineBuffer += chunk;
          const lines = sseLineBuffer.split(/\r?\n/);
          sseLineBuffer = lines.pop() ?? '';
          for (const line of lines) {
            if (!line.startsWith('data:')) continue;
            try {
              const event = JSON.parse(line.slice(5).trim()) as { type?: unknown };
              if (event.type === 'done' || event.type === 'error') {
                sawTerminalEvent = true;
              }
            } catch {
              // Preserve malformed upstream bytes; the desktop parser will report them.
            }
          }
          response.write(chunk);

          // Flush the response to ensure immediate delivery
          const resWithFlush = response as typeof response & { flush?: () => void };
          if (typeof resWithFlush.flush === 'function') {
            resWithFlush.flush();
          }
        }
      } catch (streamError) {
        if (!clientDisconnected) {
          if (timedOut) {
            this.logger.error(`SSE stream timeout for ${safePath}`);
          } else if (streamError instanceof Error && streamError.name !== 'AbortError') {
            this.logger.error(`SSE stream error: ${streamError.message}`);
          }
          if (!sawTerminalEvent) {
            this.writeSseTerminalError(
              response,
              timedOut
                ? 'The AI response timed out. Please send your message again.'
                : 'The AI response was interrupted. Please try again.',
            );
          }
        } else {
          this.logger.debug('SSE client disconnected');
        }
        if (
          streamError instanceof Error &&
          streamError.name !== 'AbortError' &&
          clientDisconnected
        ) {
          this.logger.error(`SSE stream error: ${streamError.message}`);
        }
      } finally {
        clearTimeout(timeoutId);
        response.off('close', handleClientDisconnect);
        await reader.cancel().catch(() => undefined);
        response.end();
      }
    } catch (error) {
      if (clientDisconnected) {
        this.logger.debug('SSE client disconnected before upstream headers');
      } else if (timedOut || (error instanceof Error && error.name === 'AbortError')) {
        this.logger.error(`SSE request timeout for ${safePath}`);
        if (response.headersSent) {
          this.writeSseTerminalError(
            response,
            'The AI response timed out. Please send your message again.',
          );
          response.end();
        } else {
          response.status(504).json({
            success: false,
            error: {
              code: 'GATEWAY_TIMEOUT',
              message: 'SSE stream timeout',
            },
            timestamp: new Date().toISOString(),
            path: safePath,
          });
        }
      } else if (error instanceof HttpException) {
        response.status(error.getStatus()).json({ message: error.message });
      } else {
        this.logger.error(`SSE proxy error for ${safePath}`, error);
        response.status(502).json({
          success: false,
          error: {
            code: 'BAD_GATEWAY',
            message: 'Failed to connect to backend SSE endpoint',
          },
          timestamp: new Date().toISOString(),
          path: safePath,
        });
      }
    } finally {
      clearTimeout(timeoutId);
      response.off('close', handleClientDisconnect);
    }
  }

  private writeSseTerminalError(response: ProxyContext['response'], message: string): void {
    if (response.writableEnded || response.destroyed) return;
    response.write(`data: ${JSON.stringify({ type: 'error', error: message })}\n\n`);
    const resWithFlush = response as typeof response & { flush?: () => void };
    resWithFlush.flush?.();
  }

  private getForwardedHeaders(request: ProxyContext['request']): Record<string, string> {
    const headers: Record<string, string> = {};

    Object.entries(request.headers).forEach(([key, value]) => {
      if (this.shouldForwardHeader(key) && typeof value === 'string') {
        headers[key] = value;
      }
    });

    const protocol = request.protocol;
    const host = request.get('host') || '';

    headers['X-Forwarded-For'] = request.ip || request.socket.remoteAddress || '';
    headers['X-Forwarded-Proto'] = protocol;
    headers['X-Forwarded-Host'] = host;

    return headers;
  }

  private shouldForwardHeader(headerName: string): boolean {
    const lowerName = headerName.toLowerCase();
    const skipHeaders = [
      'host',
      'content-length',
      'connection',
      'keep-alive',
      'transfer-encoding',
      'x-user-id',
      'x-organization-id',
      'x-user-email',
      'x-user-name',
      'x-organization-name',
      'x-user-role',
      'x-user-permissions',
      'x-internal-key',
      'x-internal-service-key',
      'x-capture-surface',
      'x-capture-client-session-id',
      'x-capture-installation-id',
      'x-capture-installation-id-sha256',
      'x-capture-provenance-version',
      'x-capture-provenance-expires-at',
      'x-capture-binding',
      'x-collabute-internal-context-v2',
      'x-collabute-capture-context',
      INTERNAL_CONTEXT_HEADER,
    ];
    return !skipHeaders.includes(lowerName);
  }

  private shouldForwardResponseHeader(headerName: string): boolean {
    const lowerName = headerName.toLowerCase();
    const skipHeaders = ['transfer-encoding', 'connection'];
    return !skipHeaders.includes(lowerName);
  }

  private shouldIncludeBody(method: string): boolean {
    return ['POST', 'PUT', 'PATCH'].includes(method.toUpperCase());
  }

  /**
   * Get request body - use raw body for webhooks, JSON stringify for others
   */
  private getRequestBody(
    request: ProxyContext['request'],
    handlerType?: string,
  ): BodyInit | undefined {
    // For webhooks, use raw body to preserve exact bytes for signature verification
    if (handlerType === 'webhook') {
      const rawBody = (request as unknown as { rawBody?: Buffer }).rawBody;
      if (rawBody) {
        // Node's fetch accepts Buffer (a Uint8Array) even though the DOM
        // BodyInit declaration used by TypeScript does not model Buffer.
        return rawBody as unknown as BodyInit;
      }
    }

    // Default: JSON stringify the parsed body
    return JSON.stringify(request.body);
  }

  private async runChatQaRetrievalPreflight(context: ProxyContext): Promise<{
    retrieval: RetrievalSearchResponse;
    fallbackOrder: readonly string[];
    fallbackStages: Array<{ stage: string; count: number }>;
    weakEvidence: boolean;
    augmentedRequestBody: Record<string, unknown>;
  } | null> {
    const { request, organizationId, userId, userRole } = context;
    const method = request.method.toUpperCase();
    const path = request.path;

    if (method !== 'POST' || (!CHAT_STREAM_PATH.test(path) && !QA_STREAM_PATH.test(path))) {
      return null;
    }

    if (!organizationId || !userId) {
      return null;
    }

    const body = this.getObjectBody(request.body);
    const hasSelection = this.hasSelectionPayload(body);
    if (hasSelection) {
      this.logger.debug(
        `[Proxy] retrieval_preflight_skipped_reason=selection_control_turn path=${path}`,
      );
    }
    const scopeFromPath = this.getScopeFromPath(path);
    const meetingIdFromPath = this.extractMeetingIdFromPath(path);
    const query = this.extractQueryText(body).trim();

    if (!query) {
      return null;
    }

    const contextScope = scopeFromPath ?? (body.contextScope === 'meeting' ? 'meeting' : 'home');
    const meetingId = this.extractMeetingId(body) ?? meetingIdFromPath;

    const retrievalRequest: RetrievalSearchRequest = {
      query,
      contextScope,
      meetingId: contextScope === 'meeting' ? meetingId : undefined,
      topK: RETRIEVAL_DEFAULTS.memoryTopK,
      includeGraph: true,
    };

    const syntheticUser = {
      id: userId,
      activeOrganizationId: organizationId,
      membership: userRole ? ({ role: userRole } as RequestUser['membership']) : null,
    } as RequestUser;

    const retrieval = await this.retrievalService.search({
      requestId: context.requestId,
      user: syntheticUser,
      organizationId,
      request: retrievalRequest,
    });

    const fallbackStages: Array<{ stage: string; count: number }> = [];
    const normalizedFallbackItems: RetrievalSearchResponse['fallback']['items'] = [
      ...retrieval.fallback.items,
    ];
    if (retrieval.fallback.used) {
      const stage1 = await this.fetchMeetingEvidence({
        meetingId: meetingId ?? '',
        query,
        topK: 6,
        context,
      });
      const stage1Items = this.normalizeMeetingEvidenceItems(stage1);
      normalizedFallbackItems.push(...stage1Items);
      fallbackStages.push({
        stage: FALLBACK_ORDER[0],
        count: stage1Items.length,
      });

      const stage2 = await this.retrievalService.search({
        requestId: `${context.requestId}_f2`,
        user: syntheticUser,
        organizationId,
        request: {
          query,
          contextScope,
          meetingId: contextScope === 'meeting' ? meetingId : undefined,
          topK: 8,
          includeGraph: false,
          filters: { types: ['decision', 'task', 'outcome'] },
        },
      });
      normalizedFallbackItems.push(...stage2.memory.items);
      fallbackStages.push({
        stage: FALLBACK_ORDER[1],
        count: stage2.memory.items.length,
      });

      const stage3 = await this.fetchTaskRecommendationEvidence({
        query,
        topK: 8,
        context,
      });
      const stage3Items = this.normalizeTaskEvidenceItems(stage3);
      normalizedFallbackItems.push(...stage3Items);
      fallbackStages.push({
        stage: FALLBACK_ORDER[2],
        count: stage3Items.length,
      });

      const stage4 = await this.retrievalService.search({
        requestId: `${context.requestId}_f4`,
        user: syntheticUser,
        organizationId,
        request: {
          query,
          contextScope,
          meetingId: contextScope === 'meeting' ? meetingId : undefined,
          topK: 8,
          includeGraph: false,
          filters: { types: ['feedback', 'insight', 'topic'] },
        },
      });
      normalizedFallbackItems.push(...stage4.memory.items);
      fallbackStages.push({ stage: FALLBACK_ORDER[3], count: stage4.memory.items.length });
    }

    const dedupedFallbackItems = this.dedupeRetrievalItems(normalizedFallbackItems)
      .sort((a, b) => b.score - a.score)
      .slice(0, RETRIEVAL_DEFAULTS.fallbackTopK);

    const retrievalWithNormalizedFallback: RetrievalSearchResponse = {
      ...retrieval,
      fallback: {
        ...retrieval.fallback,
        items: dedupedFallbackItems,
      },
    };

    const weakEvidence =
      !hasSelection &&
      contextScope !== 'home' &&
      !this.shouldBypassWeakEvidenceGate(query) &&
      (retrievalWithNormalizedFallback.memory.items.length <
        RETRIEVAL_DEFAULTS.minItemsToSkipFallback ||
        retrievalWithNormalizedFallback.memory.maxScore < RETRIEVAL_DEFAULTS.minScoreToAnswer);

    const sourcesUsed = Array.from(
      new Set([
        ...retrievalWithNormalizedFallback.memory.items.map((item) => item.source),
        ...retrievalWithNormalizedFallback.fallback.items.map((item) => item.source),
      ]),
    );

    const augmentedRequestBody = {
      ...body,
      retrieval: {
        ...(this.getObjectBody(body.retrieval) as Record<string, unknown>),
        mode: 'memory_first',
        contextScope,
        query,
        meetingId: contextScope === 'meeting' ? meetingId : undefined,
      },
      gatewayRetrieval: {
        retrieval: retrievalWithNormalizedFallback,
        fallbackOrder: FALLBACK_ORDER,
        fallbackStages,
        sourcesUsed,
      },
      responsePolicy: {
        requireEvidence: true,
        noClaimsWithoutEvidence: true,
        weakEvidenceBehavior: 'uncertainty_and_clarifying_question',
        sourcesUsed,
      },
    };

    return {
      retrieval: retrievalWithNormalizedFallback,
      fallbackOrder: FALLBACK_ORDER,
      fallbackStages,
      weakEvidence,
      augmentedRequestBody,
    };
  }

  private emitRetrievalMetadataEvents(
    response: ProxyContext['response'],
    preflight: {
      retrieval: RetrievalSearchResponse;
      fallbackOrder: readonly string[];
      fallbackStages: Array<{ stage: string; count: number }>;
      weakEvidence: boolean;
    },
  ): void {
    const sourcesUsed = Array.from(
      new Set(preflight.retrieval.memory.items.map((item) => item.source)),
    );
    this.writeSseEvent(response, {
      type: 'retrieval_summary',
      content: preflight.retrieval,
    });
    this.writeSseEvent(response, {
      type: 'sources_used',
      content: { sources: sourcesUsed },
    });
    this.writeSseEvent(response, {
      type: 'fallback_used',
      content: {
        used: preflight.retrieval.fallback.used,
        reason: preflight.retrieval.fallback.reason,
        order: preflight.fallbackOrder,
        stages: preflight.fallbackStages,
        weakEvidence: preflight.weakEvidence,
      },
    });
  }

  private writeSseEvent(response: ProxyContext['response'], event: Record<string, unknown>): void {
    response.write(`data: ${JSON.stringify(event)}\n\n`);
  }

  private getObjectBody(value: unknown): Record<string, unknown> {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      return {};
    }
    return value as Record<string, unknown>;
  }

  private getScopeFromPath(path: string): 'home' | 'meeting' | null {
    if (CHAT_STREAM_PATH.test(path)) {
      return 'home';
    }
    if (QA_STREAM_PATH.test(path)) {
      return 'meeting';
    }
    return null;
  }

  private extractMeetingIdFromPath(path: string): string | undefined {
    const match = path.match(QA_STREAM_PATH);
    return match?.[1];
  }

  private extractMeetingId(body: Record<string, unknown>): string | undefined {
    const candidates = [body.meetingId, body.meetingID];
    for (const candidate of candidates) {
      if (typeof candidate === 'string' && candidate.trim().length > 0) {
        return candidate.trim();
      }
    }
    return undefined;
  }

  private extractQueryText(body: Record<string, unknown>): string {
    const retrieval = this.getObjectBody(body.retrieval);
    const candidates = [retrieval.query, body.message, body.question, body.prompt];
    for (const candidate of candidates) {
      if (typeof candidate === 'string' && candidate.trim().length > 0) {
        return candidate;
      }
    }
    return '';
  }

  /**
   * Home chat can invoke integration/tool actions (Vercel, Linear, Slack, Google).
   * For these operational queries, do not short-circuit with weak-evidence gating.
   */
  private shouldBypassWeakEvidenceGate(query: string): boolean {
    const normalized = query.toLowerCase();
    return TOOL_OPERATION_KEYWORDS.some((keyword) => normalized.includes(keyword));
  }

  private hasSelectionPayload(body: Record<string, unknown>): boolean {
    const selection = this.getObjectBody(body.selection);
    const pendingId = selection.pendingId;
    const optionId = selection.optionId;
    return (
      typeof pendingId === 'string' &&
      pendingId.trim().length > 0 &&
      typeof optionId === 'string' &&
      optionId.trim().length > 0
    );
  }

  private async fetchMeetingEvidence(input: {
    meetingId: string;
    query: string;
    topK: number;
    context: ProxyContext;
  }): Promise<MeetingEvidenceResponse | null> {
    if (!input.meetingId) {
      return null;
    }

    const meetingServiceUrl =
      this.configService.get('MEETING_SERVICE_URL') ?? 'http://localhost:3001';
    const path = `/meetings/${input.meetingId}/qa/retrieval-evidence`;
    const response = await fetch(`${meetingServiceUrl}${path}`, {
      method: 'POST',
      headers: this.buildInternalHeaders(input.context, {
        audience: 'meeting',
        method: 'POST',
        path,
      }),
      body: JSON.stringify({
        query: input.query,
        topK: input.topK,
      }),
    });

    if (!response.ok) {
      return null;
    }

    return (await response.json()) as MeetingEvidenceResponse;
  }

  private async fetchTaskRecommendationEvidence(input: {
    query: string;
    topK: number;
    context: ProxyContext;
  }): Promise<TaskEvidenceResponse | null> {
    const taskServiceUrl = this.configService.get('TASK_SERVICE_URL') ?? 'http://localhost:3004';
    const path = '/internal/recommendations/evidence';
    const response = await fetch(`${taskServiceUrl}${path}`, {
      method: 'POST',
      headers: this.buildInternalHeaders(input.context, {
        audience: 'task',
        includeServiceKey: true,
        method: 'POST',
        path,
      }),
      body: JSON.stringify({
        query: input.query,
        topK: input.topK,
      }),
    });

    if (!response.ok) {
      return null;
    }

    return (await response.json()) as TaskEvidenceResponse;
  }

  private buildInternalHeaders(
    context: ProxyContext,
    options: {
      audience?: 'meeting' | 'task' | 'communication' | 'gateway-internal';
      includeServiceKey?: boolean;
      method?: string;
      path?: string;
    } = {},
  ): Record<string, string> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'x-request-id': context.requestId,
    };

    if (context.userId) {
      headers['x-user-id'] = context.userId;
    }
    if (context.organizationId) {
      headers['x-organization-id'] = context.organizationId;
    }
    if (context.userEmail) {
      headers['x-user-email'] = context.userEmail;
    }
    if (context.userName) {
      headers['x-user-name'] = context.userName;
    }
    if (context.organizationName) {
      headers['x-organization-name'] = context.organizationName;
    }
    if (context.userRole) {
      headers['x-user-role'] = context.userRole;
    }
    if (context.userPermissions) {
      headers['x-user-permissions'] = context.userPermissions;
    }
    const internalContextHeader = this.buildSignedInternalContextHeader(
      context,
      options.audience,
      options.method && options.path ? { method: options.method, path: options.path } : undefined,
    );
    if (internalContextHeader) {
      headers[INTERNAL_CONTEXT_HEADER] = internalContextHeader;
    }
    if (options.includeServiceKey) {
      const internalKey = this.configService.get('INTERNAL_SERVICE_KEY');
      if (internalKey) {
        headers['x-internal-service-key'] = internalKey;
      }
    }

    return headers;
  }

  private buildSignedInternalContextHeader(
    context: ProxyContext,
    audience = 'gateway-internal',
    requestBinding?: { method: string; path: string },
  ): string | null {
    const secret = this.configService.get('INTERNAL_SERVICE_KEY');
    if (!secret || !context.userId || !context.organizationId) {
      return null;
    }

    const now = Date.now();
    const expiryCandidates = [
      now + INTERNAL_CONTEXT_TTL_MS,
      context.verifiedSessionExpiresAt,
      context.captureProvenanceExpiresAt,
    ].filter((value): value is number => typeof value === 'number' && Number.isFinite(value));
    const expiresAt = Math.min(...expiryCandidates);
    const normalizedPath = (
      (requestBinding?.path ?? context.request.path).replace(/^\/api/, '') || '/'
    ).replace(/\/{2,}/g, '/');
    const captureBinding =
      context.captureClientSessionId &&
      context.captureMembershipId &&
      context.captureProvenanceVersion !== undefined
        ? buildCaptureContextBinding({
            userId: context.userId,
            organizationId: context.organizationId,
            membershipId: context.captureMembershipId,
            clientSessionId: context.captureClientSessionId,
            version: context.captureProvenanceVersion,
          })
        : undefined;
    return signInternalContext(
      {
        version: 2,
        audience,
        method: (requestBinding?.method ?? context.request.method).toUpperCase(),
        path: normalizedPath,
        jti: randomUUID(),
        userId: context.userId,
        organizationId: context.organizationId,
        userEmail: context.userEmail,
        userName: context.userName,
        organizationName: context.organizationName,
        userRole: context.userRole,
        userPermissions: context.userPermissions,
        captureSurface: context.captureSurface ?? 'LEGACY',
        captureClientSessionId: context.captureClientSessionId,
        captureInstallationIdSha256: context.captureInstallationIdSha256,
        captureMembershipId: context.captureMembershipId,
        captureProvenanceVersion: context.captureProvenanceVersion,
        captureProvenanceExpiresAt: context.captureProvenanceExpiresAt,
        captureBinding,
        requestId: context.requestId,
        iat: now,
        exp: expiresAt,
      },
      secret,
    );
  }

  private normalizeMeetingEvidenceItems(
    payload: MeetingEvidenceResponse | null,
  ): RetrievalSearchResponse['fallback']['items'] {
    const items = payload?.memory?.items ?? [];
    return items.map((item) => ({
      id: item.id,
      type: item.type,
      title: item.text.slice(0, 120),
      textSnippet: item.text,
      score: item.score,
      source: item.source,
      date: item.timestamp,
      metadata: item.metadata,
    }));
  }

  private normalizeTaskEvidenceItems(
    payload: TaskEvidenceResponse | null,
  ): RetrievalSearchResponse['fallback']['items'] {
    const evidence = payload?.evidence ?? [];
    return evidence.map((item) => ({
      id: item.id,
      type: 'task',
      title: item.title,
      textSnippet: item.description,
      score: item.score,
      source: 'task_service',
      date: item.createdAt,
      metadata: {
        sourceReferences: item.sourceReferences,
      },
    }));
  }

  private dedupeRetrievalItems(
    items: RetrievalSearchResponse['fallback']['items'],
  ): RetrievalSearchResponse['fallback']['items'] {
    const map = new Map<string, RetrievalSearchResponse['fallback']['items'][number]>();
    for (const item of items) {
      const key = `${item.type}:${item.id}`;
      const existing = map.get(key);
      if (!existing || item.score > existing.score) {
        map.set(key, item);
      }
    }
    return Array.from(map.values());
  }
}

interface MeetingEvidenceResponse {
  memory?: {
    items?: Array<{
      id: string;
      type: 'meeting' | 'decision' | 'topic' | 'task' | 'outcome' | 'feedback' | 'insight';
      text: string;
      score: number;
      source: 'graph_memory' | 'meeting_transcript' | 'feedback_store' | 'task_service';
      timestamp?: string;
      metadata?: Record<string, unknown>;
    }>;
  };
}

interface TaskEvidenceResponse {
  evidence?: Array<{
    id: string;
    title: string;
    description?: string;
    score: number;
    createdAt: string;
    sourceReferences: Array<{
      type: string;
      id: string;
      label: string;
      excerpt?: string;
    }>;
  }>;
}
