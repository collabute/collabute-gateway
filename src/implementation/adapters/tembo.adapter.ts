import { Injectable } from '@nestjs/common';
import type { ImplementationRunStatus } from '@/database/schema';
import type {
  CodingAgentAdapter,
  CodingAgentStatus,
  LaunchCodingAgentInput,
  LaunchCodingAgentResult,
} from './adapter.types';
import { TEMBO_API_BASE } from '@/integrations/coding-agents/coding-agents.types';
import { buildLaunchPrompt } from './launch-prompt';
import { parseJsonResponse, toCodingAgentApiError } from './parse-json-response';

interface TemboRepository {
  id?: string;
  name?: string;
  owner?: string | null;
  url?: string;
}

interface TemboPullRequest {
  url?: string;
  status?: string;
  sourceBranch?: string | null;
  createdAt?: string;
}

export interface TemboSession {
  id?: string;
  htmlUrl?: string;
  branchName?: string | null;
  state?: {
    current?: string;
    isQueued?: boolean;
    isCancelled?: boolean;
    isCompleted?: boolean;
    isFailed?: boolean;
    inProgress?: boolean;
  };
  artifacts?: Array<{ type?: string; pullRequests?: TemboPullRequest[] }>;
}

@Injectable()
export class TemboAdapter implements CodingAgentAdapter {
  readonly provider = 'tembo' as const;
  // Tembo has no per-session MCP field.
  readonly acceptsMcpServers = false;

  async launch(apiKey: string, input: LaunchCodingAgentInput): Promise<LaunchCodingAgentResult> {
    const repositoryId = await this.resolveRepositoryId(apiKey, input.repoUrl);

    const created = await this.request<TemboSession>(apiKey, '/v1/sessions', {
      method: 'POST',
      body: {
        description: buildLaunchPrompt(input),
        codeRepositoryIds: [repositoryId],
        baseBranch: input.baseBranch,
        queueRightAway: true,
      },
    });

    if (!created.id) {
      throw new Error('Tembo launch did not return a session id');
    }

    return {
      externalRunId: created.id,
      agentUrl: created.htmlUrl,
    };
  }

  async followUp(
    apiKey: string,
    sessionAgentId: string,
    input: LaunchCodingAgentInput,
  ): Promise<LaunchCodingAgentResult> {
    // Continue the same session so Tembo pushes to the PR it already opened.
    await this.request(apiKey, '/v1/messages', {
      method: 'POST',
      body: {
        sessionId: sessionAgentId,
        content: buildLaunchPrompt(input, ['Stay on the existing pull request.']),
      },
    });
    return { externalRunId: sessionAgentId };
  }

  async getStatus(apiKey: string, externalRunId: string): Promise<CodingAgentStatus> {
    const session = await this.request<TemboSession>(apiKey, `/v1/sessions/${externalRunId}`, {
      method: 'GET',
    });

    const status = mapTemboStatus(session.state);
    const pr = pickTemboPullRequest(session);
    return {
      status,
      prUrl: pr?.url,
      branch: pr?.sourceBranch ?? session.branchName ?? undefined,
      error: status === 'failed' ? 'The Tembo session failed.' : undefined,
    };
  }

  async cancel(apiKey: string, externalRunId: string): Promise<boolean> {
    await this.request(apiKey, `/v1/sessions/${externalRunId}/stop`, { method: 'POST' });
    return true;
  }

  /** Tembo sessions take Tembo repository ids, not GitHub URLs. */
  private async resolveRepositoryId(apiKey: string, repoUrl: string): Promise<string> {
    const target = repoKey(repoUrl);
    let cursor: string | null = null;

    for (let page = 0; page < 20; page += 1) {
      const query = new URLSearchParams({ limit: '100' });
      if (cursor) query.set('cursor', cursor);
      const listed = await this.request<{ items?: TemboRepository[]; nextCursor?: string | null }>(
        apiKey,
        `/v1/repositories?${query.toString()}`,
        { method: 'GET' },
      );

      const match = listed.items?.find(
        (repo) =>
          (repo.url && repoKey(repo.url) === target) ||
          (repo.owner && repo.name && `${repo.owner}/${repo.name}`.toLowerCase() === target),
      );
      if (match?.id) return match.id;

      cursor = listed.nextCursor ?? null;
      if (!cursor) break;
    }

    throw new Error(
      `Tembo does not have access to ${target}. Enable the repository in Tembo, then try again.`,
    );
  }

  private async request<T>(
    apiKey: string,
    path: string,
    options: { method: string; body?: Record<string, unknown> },
  ): Promise<T> {
    const response = await fetch(`${TEMBO_API_BASE}${path}`, {
      method: options.method,
      // Only declare JSON when sending it; bodyless POSTs (stop) carry none.
      headers: {
        Authorization: `Bearer ${apiKey}`,
        ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: options.body ? JSON.stringify(options.body) : undefined,
    });

    const parsed = await parseJsonResponse<T>(response);

    if (!response.ok) {
      throw toCodingAgentApiError('Tembo', response.status, parsed);
    }

    return parsed;
  }
}

export function mapTemboStatus(state?: TemboSession['state']): ImplementationRunStatus {
  switch (state?.current) {
    case 'queued':
      return 'queued';
    case 'inProgress':
      return 'running';
    case 'completed':
      return 'awaiting_pr';
    case 'failed':
      return 'failed';
    case 'cancelled':
      return 'cancelled';
  }

  if (state?.isCancelled) return 'cancelled';
  if (state?.isFailed) return 'failed';
  if (state?.isCompleted) return 'awaiting_pr';
  if (state?.isQueued) return 'queued';
  return 'running';
}

/** Latest open PR from the session's PullRequest artifacts. */
function pickTemboPullRequest(session: TemboSession): TemboPullRequest | null {
  const pullRequests = (session.artifacts ?? [])
    .flatMap((artifact) => artifact.pullRequests ?? [])
    .filter((pr) => pr.url?.trim())
    .sort((a, b) => (b.createdAt ?? '').localeCompare(a.createdAt ?? ''));
  return pullRequests.find((pr) => pr.status !== 'closed') ?? pullRequests[0] ?? null;
}

/** `owner/name`, lowercased, from a GitHub URL with or without scheme. */
function repoKey(url: string): string {
  return url
    .trim()
    .replace(/^https?:\/\//i, '')
    .replace(/^(www\.)?github\.com\//i, '')
    .replace(/\.git$/i, '')
    .replace(/\/+$/, '')
    .toLowerCase();
}
