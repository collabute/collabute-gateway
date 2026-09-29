import { Injectable, Logger } from '@nestjs/common';
import type { ImplementationRunStatus } from '@/database/schema';
import type {
  CodingAgentAdapter,
  CodingAgentStatus,
  LaunchCodingAgentInput,
  LaunchCodingAgentResult,
} from './adapter.types';
import { parseJsonResponse } from './parse-json-response';

const CURSOR_API_BASE = 'https://api.cursor.com/v1';

interface CursorAgentResponse {
  id?: string;
  url?: string;
  status?: string;
  latestRunId?: string;
  git?: { branches?: string[]; prUrl?: string };
}

interface CursorCreateResponse {
  agent?: CursorAgentResponse;
  run?: { id?: string; status?: string };
}

interface CursorRunResponse {
  id?: string;
  status?: string;
}

@Injectable()
export class CursorAdapter implements CodingAgentAdapter {
  readonly provider = 'cursor' as const;
  private readonly logger = new Logger(CursorAdapter.name);

  async launch(apiKey: string, input: LaunchCodingAgentInput): Promise<LaunchCodingAgentResult> {
    const extras = [
      input.issueUrl ? `Related issue: ${input.issueUrl}` : null,
      input.prUrl ? `Existing pull request: ${input.prUrl}` : null,
    ].filter((line): line is string => Boolean(line));
    const prompt = extras.length > 0 ? `${input.prompt}\n\n${extras.join('\n')}` : input.prompt;

    const body: Record<string, unknown> = {
      prompt: { text: prompt },
      repos: input.prUrl
        ? [{ url: input.repoUrl, prUrl: input.prUrl }]
        : [{ url: input.repoUrl, startingRef: input.baseBranch }],
      autoCreatePR: !input.prUrl,
    };

    if (input.mcpServers?.length) {
      body.mcpServers = input.mcpServers.map((server) => ({
        name: server.name,
        type: 'http',
        url: server.url,
        headers: server.headers,
      }));
    }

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
    const extras = [
      input.issueUrl ? `Related issue: ${input.issueUrl}` : null,
      input.prUrl ? `Existing pull request: ${input.prUrl}` : null,
      `Continue this Cursor agent session (${sessionAgentId}). Stay on the existing pull request.`,
    ].filter((line): line is string => Boolean(line));
    const prompt = extras.length > 0 ? `${input.prompt}\n\n${extras.join('\n')}` : input.prompt;

    await this.request<CursorRunResponse>(apiKey, `/agents/${sessionAgentId}/runs`, {
      method: 'POST',
      body: { prompt: { text: prompt } },
    });

    return { externalRunId: sessionAgentId };
  }

  async getStatus(apiKey: string, externalRunId: string): Promise<CodingAgentStatus> {
    const agent = await this.request<CursorAgentResponse>(apiKey, `/agents/${externalRunId}`, {
      method: 'GET',
    });

    let runStatus: string | undefined;
    if (agent.latestRunId) {
      const run = await this.request<CursorRunResponse>(
        apiKey,
        `/agents/${externalRunId}/runs/${agent.latestRunId}`,
        { method: 'GET' },
      );
      runStatus = run.status;
    }

    return {
      status: mapCursorStatus(agent.status, runStatus),
      prUrl: agent.git?.prUrl,
      branch: agent.git?.branches?.[0],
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

    await this.request(apiKey, `/agents/${externalRunId}/runs/${agent.latestRunId}/cancel`, {
      method: 'POST',
    });
    return true;
  }

  private async request<T>(
    apiKey: string,
    path: string,
    options: { method: string; body?: Record<string, unknown> },
  ): Promise<T> {
    const response = await fetch(`${CURSOR_API_BASE}${path}`, {
      method: options.method,
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: options.body ? JSON.stringify(options.body) : undefined,
    });

    const parsed = await parseJsonResponse<T>(response);

    if (!response.ok) {
      const message =
        (parsed as { message?: string; error?: string }).message ??
        (parsed as { error?: string }).error ??
        `Cursor API ${response.status}`;
      throw new Error(message);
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
  if (run === 'ERROR' || run === 'FAILED') return 'failed';
  if (run === 'FINISHED' || run === 'COMPLETED') return 'awaiting_pr';
  if (run === 'CREATING' || run === 'RUNNING') return 'running';

  const agent = (agentStatus ?? '').toUpperCase();
  if (agent === 'ARCHIVED') return 'cancelled';
  if (agent === 'ERROR' || agent === 'FAILED') return 'failed';
  if (agent === 'FINISHED') return 'awaiting_pr';
  return 'running';
}
