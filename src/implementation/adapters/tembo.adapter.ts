import { Injectable } from '@nestjs/common';
import type { ImplementationRunStatus } from '@/database/schema';
import type {
  CodingAgentAdapter,
  CodingAgentStatus,
  LaunchCodingAgentInput,
  LaunchCodingAgentResult,
} from './adapter.types';
import { TEMBO_API_BASE } from '@/integrations/coding-agents/coding-agents.types';
import { parseJsonResponse } from './parse-json-response';

interface TemboTask {
  id?: string;
  status?: string;
  title?: string;
  url?: string;
  prUrl?: string;
  pullRequestUrl?: string;
  branch?: string;
}

@Injectable()
export class TemboAdapter implements CodingAgentAdapter {
  readonly provider = 'tembo' as const;

  async launch(apiKey: string, input: LaunchCodingAgentInput): Promise<LaunchCodingAgentResult> {
    const extras = [
      input.issueUrl ? `Related issue: ${input.issueUrl}` : null,
      input.prUrl ? `Existing pull request: ${input.prUrl}` : null,
    ].filter((line): line is string => Boolean(line));
    const prompt = extras.length > 0 ? `${input.prompt}\n\n${extras.join('\n')}` : input.prompt;

    const created = await this.request<TemboTask>(apiKey, '/task/create', {
      method: 'POST',
      body: {
        prompt,
        repositories: [input.repoUrl],
        branch: input.baseBranch,
        queueRightAway: true,
      },
    });

    if (!created.id) {
      throw new Error('Tembo launch did not return a task id');
    }

    return {
      externalRunId: created.id,
      agentUrl: created.url,
    };
  }

  async followUp(
    apiKey: string,
    _sessionAgentId: string,
    input: LaunchCodingAgentInput,
  ): Promise<LaunchCodingAgentResult> {
    return this.launch(apiKey, input);
  }

  async getStatus(apiKey: string, externalRunId: string): Promise<CodingAgentStatus> {
    const task = await this.request<TemboTask>(apiKey, `/task/${externalRunId}`, {
      method: 'GET',
    });

    return {
      status: mapTemboStatus(task.status),
      prUrl: task.prUrl ?? task.pullRequestUrl,
      branch: task.branch,
    };
  }

  async cancel(apiKey: string, externalRunId: string): Promise<boolean> {
    await this.request(apiKey, `/task/${externalRunId}/cancel`, { method: 'POST' });
    return true;
  }

  private async request<T>(
    apiKey: string,
    path: string,
    options: { method: string; body?: Record<string, unknown> },
  ): Promise<T> {
    const response = await fetch(`${TEMBO_API_BASE}${path}`, {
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
        (parsed as { error?: string; message?: string }).error ??
        (parsed as { message?: string }).message ??
        `Tembo API ${response.status}`;
      throw new Error(message);
    }

    return parsed;
  }
}

export function mapTemboStatus(status?: string): ImplementationRunStatus {
  switch ((status ?? '').toLowerCase()) {
    case 'queued':
    case 'pending':
      return 'queued';
    case 'in_progress':
    case 'running':
    case 'open':
      return 'running';
    case 'awaiting_pr':
    case 'pr_ready':
    case 'completed':
    case 'done':
    case 'success':
      return 'awaiting_pr';
    case 'failed':
    case 'error':
      return 'failed';
    case 'cancelled':
    case 'canceled':
      return 'cancelled';
    default:
      return 'running';
  }
}
