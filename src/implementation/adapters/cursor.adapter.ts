import { Injectable, Logger } from '@nestjs/common';
import type { ImplementationRunStatus } from '@/database/schema';
import type {
  CodingAgentAdapter,
  CodingAgentStatus,
  LaunchCodingAgentInput,
  LaunchCodingAgentResult,
  McpServerAttachment,
} from './adapter.types';
import { buildLaunchPrompt } from './launch-prompt';
import {
  CodingAgentApiError,
  parseJsonResponse,
  toCodingAgentApiError,
} from './parse-json-response';

const CURSOR_API_BASE = 'https://api.cursor.com/v1';

interface CursorAgentResponse {
  id?: string;
  url?: string;
  status?: string;
  latestRunId?: string;
}

interface CursorCreateResponse {
  agent?: CursorAgentResponse;
  run?: CursorRunResponse;
}

interface CursorRunGitBranch {
  repoUrl?: string;
  branch?: string;
  prUrl?: string;
}

interface CursorRunResponse {
  id?: string;
  status?: string;
  result?: string;
  git?: { branches?: CursorRunGitBranch[] };
}

@Injectable()
export class CursorAdapter implements CodingAgentAdapter {
  readonly provider = 'cursor' as const;
  readonly acceptsMcpServers = true;
  private readonly logger = new Logger(CursorAdapter.name);

  async launch(apiKey: string, input: LaunchCodingAgentInput): Promise<LaunchCodingAgentResult> {
    const body: Record<string, unknown> = {
      prompt: { text: buildLaunchPrompt(input) },
      repos: input.prUrl
        ? [{ url: input.repoUrl, prUrl: input.prUrl }]
        : [{ url: input.repoUrl, startingRef: input.baseBranch }],
      autoCreatePR: !input.prUrl,
    };

    const mcpServers = toCursorMcpServers(input.mcpServers);
    if (mcpServers) body.mcpServers = mcpServers;

    const created = await this.request<CursorCreateResponse>(apiKey, '/agents', {
      method: 'POST',
      body,
    });

    const agentId = created.agent?.id;
    if (!agentId) {
      throw new Error('Cursor launch did not return an agent id');
    }

    return {
      externalRunId: agentId,
      agentUrl: created.agent?.url,
    };
  }

  async followUp(
    apiKey: string,
    sessionAgentId: string,
    input: LaunchCodingAgentInput,
  ): Promise<LaunchCodingAgentResult> {
    const body: Record<string, unknown> = {
      prompt: {
        text: buildLaunchPrompt(input, [
          `Continue this Cursor agent session (${sessionAgentId}). Stay on the existing pull request.`,
        ]),
      },
    };
    // The MCP token minted at launch expires after a day, so send a fresh one.
    const mcpServers = toCursorMcpServers(input.mcpServers);
    if (mcpServers) body.mcpServers = mcpServers;

    try {
      await this.request<{ run?: CursorRunResponse }>(apiKey, `/agents/${sessionAgentId}/runs`, {
        method: 'POST',
        body,
      });
    } catch (error) {
      // Archived, expired, or deleted agents cannot take another run. Start a
      // new agent on the same pull request instead of failing the follow-up.
      if (input.prUrl && isGoneAgentError(error)) {
        this.logger.warn(`Cursor agent ${sessionAgentId} is gone; relaunching on ${input.prUrl}`);
        return this.launch(apiKey, input);
      }
      throw error;
    }

    return { externalRunId: sessionAgentId };
  }

  async getStatus(apiKey: string, externalRunId: string): Promise<CodingAgentStatus> {
    const agent = await this.request<CursorAgentResponse>(apiKey, `/agents/${externalRunId}`, {
      method: 'GET',
    });

    // Execution state, pushed branches, and PR links live on runs, not the agent.
    const run = agent.latestRunId
      ? await this.request<CursorRunResponse>(
          apiKey,
          `/agents/${externalRunId}/runs/${agent.latestRunId}`,
          { method: 'GET' },
        )
      : null;

    const status = mapCursorStatus(agent.status, run?.status);
    const pushed = pickPushedBranch(run?.git?.branches);
    return {
      status,
      prUrl: pushed?.prUrl,
      branch: pushed?.branch,
      error: status === 'failed' ? cursorFailureMessage(run) : undefined,
      summary: run?.result?.trim() || undefined,
    };
  }

  async cancel(apiKey: string, externalRunId: string): Promise<boolean> {
    const agent = await this.request<CursorAgentResponse>(apiKey, `/agents/${externalRunId}`, {
      method: 'GET',
    });

    if (!agent.latestRunId) {
      this.logger.warn(`Cursor agent ${externalRunId} has no active run to cancel`);
      return false;
    }

    try {
      await this.request(apiKey, `/agents/${externalRunId}/runs/${agent.latestRunId}/cancel`, {
        method: 'POST',
      });
    } catch (error) {
      // 409 run_not_cancellable: the run already finished, failed, or was cancelled.
      if (error instanceof CodingAgentApiError && error.status === 409) return false;
      throw error;
    }
    return true;
  }

  private async request<T>(
    apiKey: string,
    path: string,
    options: { method: string; body?: Record<string, unknown> },
  ): Promise<T> {
    const response = await fetch(`${CURSOR_API_BASE}${path}`, {
      method: options.method,
      // Cursor rejects a bodyless POST (e.g. cancel) that declares a JSON body.
      headers: {
        Authorization: `Bearer ${apiKey}`,
        ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: options.body ? JSON.stringify(options.body) : undefined,
    });

    const parsed = await parseJsonResponse<T>(response);

    if (!response.ok) {
      throw toCodingAgentApiError('Cursor', response.status, parsed);
    }

    return parsed;
  }
}

export function mapCursorStatus(
  agentStatus?: string,
  runStatus?: string,
): ImplementationRunStatus {
  const run = (runStatus ?? '').toUpperCase();
  if (run === 'CANCELLED' || run === 'CANCELED') return 'cancelled';
  if (run === 'ERROR' || run === 'FAILED' || run === 'EXPIRED') return 'failed';
  if (run === 'FINISHED' || run === 'COMPLETED') return 'awaiting_pr';
  if (run === 'CREATING' || run === 'RUNNING') return 'running';

  const agent = (agentStatus ?? '').toUpperCase();
  if (agent === 'ARCHIVED') return 'cancelled';
  if (agent === 'ERROR' || agent === 'FAILED') return 'failed';
  if (agent === 'FINISHED') return 'awaiting_pr';
  return 'running';
}

/** Prefers the branch that has a PR; Cursor reports one entry per pushed branch. */
function pickPushedBranch(
  branches: CursorRunGitBranch[] | undefined,
): { branch?: string; prUrl?: string } | null {
  if (!branches?.length) return null;
  const withPr = [...branches].reverse().find((entry) => entry.prUrl?.trim());
  const entry = withPr ?? branches.find((item) => item.branch?.trim()) ?? null;
  if (!entry) return null;
  return {
    branch: entry.branch?.trim() || undefined,
    prUrl: entry.prUrl?.trim() || undefined,
  };
}

function cursorFailureMessage(run: CursorRunResponse | null): string {
  if (run?.status?.toUpperCase() === 'EXPIRED') {
    return 'The Cursor run expired before it finished.';
  }
  const detail = run?.result?.trim();
  return detail ? `Cursor run failed: ${detail}` : 'The Cursor run failed.';
}

function isGoneAgentError(error: unknown): boolean {
  return (
    error instanceof CodingAgentApiError &&
    (error.code === 'agent_archived' || error.code === 'agent_not_found' || error.status === 404)
  );
}

function toCursorMcpServers(
  servers: McpServerAttachment[] | undefined,
): Record<string, unknown>[] | undefined {
  if (!servers?.length) return undefined;
  return servers.map((server) => ({
    name: server.name,
    type: 'http',
    url: server.url,
    headers: server.headers,
  }));
}
