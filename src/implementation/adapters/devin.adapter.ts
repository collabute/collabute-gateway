import { createHash } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import type { ImplementationRunStatus } from '@/database/schema';
import { DEVIN_API_BASE } from '@/integrations/coding-agents/coding-agents.types';
import {
  DEVIN_NO_ORG_MESSAGE,
  devinOrgId,
  type DevinSelf,
} from '@/integrations/coding-agents/devin-self';
import type {
  CodingAgentAdapter,
  CodingAgentStatus,
  LaunchCodingAgentInput,
  LaunchCodingAgentResult,
} from './adapter.types';
import { buildLaunchPrompt } from './launch-prompt';
import {
  CodingAgentApiError,
  parseJsonResponse,
  toCodingAgentApiError,
} from './parse-json-response';

/** Keys don't move between orgs, so the org id only needs refreshing occasionally. */
const ORG_ID_TTL_MS = 60 * 60 * 1000;
const MESSAGE_PAGE_SIZE = 200;
const MAX_MESSAGE_PAGES = 10;
/** Sessions whose message cursor we remember, so polls only read new messages. */
const MAX_TRACKED_SESSIONS = 500;
/**
 * How long after our message a stopped session gets to pick it up before we
 * stop treating it as "still starting". Covers resume after inactivity.
 */
const FOLLOW_UP_PICKUP_MS = 10 * 60 * 1000;
const MAX_REPO_PAGES = 10;
const TITLE_MAX = 80;

interface DevinPullRequest {
  pr_url?: string;
  pr_state?: string | null;
}

export interface DevinSession {
  session_id?: string;
  url?: string;
  status?: string;
  status_detail?: string | null;
  is_archived?: boolean;
  pull_requests?: DevinPullRequest[];
}

interface DevinMessage {
  source?: 'devin' | 'user';
  message?: string;
  created_at?: number;
}

interface DevinPage<T> {
  items?: T[];
  end_cursor?: string | null;
  has_next_page?: boolean;
}

interface DevinRepository {
  repo_path?: string;
}

interface MessageCursor {
  /** Cursor that fetched the last page we read; re-reading it picks up new messages. */
  resumeAfter: string | null;
  last: DevinMessage | null;
  lastFromDevin: DevinMessage | null;
  /** False when we stopped at the page cap before reaching the newest message. */
  complete: boolean;
}

/** Suspension reasons that mean the org can't pay for more Devin work. */
const BILLING_STOP_MESSAGES: Record<string, string> = {
  out_of_credits: 'Devin stopped: the Devin organization is out of credits.',
  out_of_quota: 'Devin stopped: the Devin organization is out of quota.',
  no_quota_allocation: 'Devin stopped: this Devin key has no quota allocated.',
  payment_declined: 'Devin stopped: the Devin payment was declined.',
  usage_limit_exceeded: 'Devin stopped: a Devin usage limit was reached.',
  org_usage_limit_exceeded: 'Devin stopped: the Devin organization usage limit was reached.',
  user_usage_limit_exceeded: 'Devin stopped: the Devin user usage limit was reached.',
  total_session_limit_exceeded: 'Devin stopped: the Devin session limit was reached.',
  contract_expired: 'Devin stopped: the Devin contract expired.',
};

@Injectable()
export class DevinAdapter implements CodingAgentAdapter {
  readonly provider = 'devin' as const;
  // Devin only takes MCP servers at the org level, not per session.
  readonly acceptsMcpServers = false;
  private readonly logger = new Logger(DevinAdapter.name);
  /** SHA-256 of the API key → Devin org id. Never keyed by the raw key. */
  private readonly orgIds = new Map<string, { orgId: string; expiresAt: number }>();
  private readonly messageCursors = new Map<string, MessageCursor>();

  async launch(apiKey: string, input: LaunchCodingAgentInput): Promise<LaunchCodingAgentResult> {
    const orgId = await this.resolveOrgId(apiKey);
    const repo = await this.resolveRepoPath(apiKey, orgId, input.repoUrl);

    // Devin has no base-branch field, so the branch goes in the prompt.
    const extraLines = input.prUrl
      ? [
          'Check out the branch of the existing pull request, push your changes to it, and do not open a new pull request.',
        ]
      : [
          `Base your work on the ${input.baseBranch} branch and open the pull request against ${input.baseBranch}.`,
        ];

    const created = await this.request<DevinSession>(
      apiKey,
      `/v3/organizations/${orgId}/sessions`,
      {
        method: 'POST',
        body: {
          prompt: buildLaunchPrompt(input, extraLines),
          repos: [repo],
          title: sessionTitle(input.prompt),
          tags: ['collabute'],
        },
      },
    );

    if (!created.session_id) {
      throw new Error('Devin launch did not return a session id');
    }

    return {
      externalRunId: created.session_id,
      agentUrl: created.url,
    };
  }

  async followUp(
    apiKey: string,
    sessionAgentId: string,
    input: LaunchCodingAgentInput,
  ): Promise<LaunchCodingAgentResult> {
    const orgId = await this.resolveOrgId(apiKey);

    try {
      // Messages wake a suspended session, so Devin picks up where it stopped.
      await this.request(apiKey, `/v3/organizations/${orgId}/sessions/${sessionAgentId}/messages`, {
        method: 'POST',
        body: {
          message: buildLaunchPrompt(input, ['Stay on the existing pull request.']),
        },
      });
    } catch (error) {
      // Deleted or archived sessions can't take messages. Start a new session
      // on the same pull request instead of failing the follow-up.
      if (input.prUrl && isGoneSessionError(error)) {
        this.logger.warn(`Devin session ${sessionAgentId} is gone; relaunching on ${input.prUrl}`);
        return this.launch(apiKey, input);
      }
      throw error;
    }

    return { externalRunId: sessionAgentId };
  }

  async getStatus(apiKey: string, externalRunId: string): Promise<CodingAgentStatus> {
    const orgId = await this.resolveOrgId(apiKey);
    const session = await this.request<DevinSession>(
      apiKey,
      `/v3/organizations/${orgId}/sessions/${externalRunId}`,
      { method: 'GET' },
    );

    const pr = pickDevinPullRequest(session.pull_requests);
    let status = mapDevinStatus(session.status, session.status_detail, Boolean(pr));
    let summary: string | undefined;

    if (status === 'awaiting_pr') {
      const latest = await this.latestMessages(apiKey, orgId, externalRunId).catch(
        (error: unknown) => {
          const message = error instanceof Error ? error.message : 'message lookup failed';
          this.logger.warn(`Devin messages for ${externalRunId} unavailable: ${message}`);
          return null;
        },
      );
      if (latest && isUnansweredFollowUp(session, latest)) {
        status = 'running';
      } else if (latest?.complete) {
        summary = latest.lastFromDevin?.message?.trim() || undefined;
      }
    }

    return {
      status,
      prUrl: pr?.pr_url?.trim() || undefined,
      error: status === 'failed' ? devinFailureMessage(session) : undefined,
      summary,
    };
  }

  async cancel(apiKey: string, externalRunId: string): Promise<boolean> {
    const orgId = await this.resolveOrgId(apiKey);
    try {
      await this.request(
        apiKey,
        `/v3/organizations/${orgId}/sessions/${externalRunId}?archive=false`,
        { method: 'DELETE' },
      );
    } catch (error) {
      // 404/409: the session is already gone or already stopped.
      if (error instanceof CodingAgentApiError && (error.status === 404 || error.status === 409)) {
        return false;
      }
      throw error;
    }
    return true;
  }

  /** Devin routes are org-scoped; the key's org comes from `/v3/self`. */
  private async resolveOrgId(apiKey: string): Promise<string> {
    const cacheKey = createHash('sha256').update(apiKey).digest('hex');
    const cached = this.orgIds.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) return cached.orgId;

    const self = await this.request<DevinSelf>(apiKey, '/v3/self', { method: 'GET' });
    const orgId = devinOrgId(self);
    if (!orgId) throw new Error(DEVIN_NO_ORG_MESSAGE);

    this.orgIds.set(cacheKey, { orgId, expiresAt: Date.now() + ORG_ID_TTL_MS });
    return orgId;
  }

  /**
   * Devin's own path for the repo, so `repos` matches what Devin indexed. The
   * repository list is a beta endpoint: if it fails, fall back to
   * `owner/name` and let session creation report any access problem.
   */
  private async resolveRepoPath(apiKey: string, orgId: string, repoUrl: string): Promise<string> {
    const target = repoKey(repoUrl);
    const name = target.split('/').pop() ?? target;
    let after: string | null = null;
    let readEveryPage = false;

    try {
      for (let page = 0; page < MAX_REPO_PAGES; page += 1) {
        const query = new URLSearchParams({
          first: '100',
          filter_name: name,
          load_indexing_status: 'false',
        });
        if (after) query.set('after', after);
        const listed = await this.request<DevinPage<DevinRepository>>(
          apiKey,
          `/v3beta1/organizations/${orgId}/repositories?${query.toString()}`,
          { method: 'GET' },
        );

        const match = listed.items?.find(
          (repo) => repo.repo_path && repoKey(repo.repo_path) === target,
        );
        if (match?.repo_path) return match.repo_path;

        after = listed.has_next_page ? (listed.end_cursor ?? null) : null;
        if (!after) {
          readEveryPage = true;
          break;
        }
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : 'repository lookup failed';
      this.logger.warn(`Devin repository lookup failed; launching with ${target}: ${message}`);
      return target;
    }

    // Only claim "no access" after reading the whole list.
    if (!readEveryPage) {
      this.logger.warn(`Devin repository list too long to scan; launching with ${target}`);
      return target;
    }

    throw new Error(
      `Devin does not have access to ${target}. Add the repository to Devin's GitHub connection, then try again.`,
    );
  }

  /**
   * The newest messages in a session. Devin lists messages oldest first with a
   * forward cursor only, so remember where the last page started and resume
   * there instead of walking the whole history on every poll.
   */
  private async latestMessages(
    apiKey: string,
    orgId: string,
    sessionId: string,
  ): Promise<MessageCursor> {
    const previous = this.messageCursors.get(sessionId);
    let { last, lastFromDevin } = previous ?? { last: null, lastFromDevin: null };
    let after = previous?.resumeAfter ?? null;
    let resumeAfter = after;
    let complete = false;

    for (let page = 0; page < MAX_MESSAGE_PAGES; page += 1) {
      const query = new URLSearchParams({ first: String(MESSAGE_PAGE_SIZE) });
      if (after) query.set('after', after);
      const listed = await this.request<DevinPage<DevinMessage>>(
        apiKey,
        `/v3/organizations/${orgId}/sessions/${sessionId}/messages?${query.toString()}`,
        { method: 'GET' },
      );

      for (const message of listed.items ?? []) {
        last = message;
        if (message.source === 'devin' && message.message?.trim()) lastFromDevin = message;
      }

      resumeAfter = after;
      const next = listed.has_next_page ? (listed.end_cursor ?? null) : null;
      if (!next) {
        complete = true;
        break;
      }
      after = next;
      // Stopped at the cap: the next poll carries on from here.
      resumeAfter = next;
    }

    const cursor = { resumeAfter, last, lastFromDevin, complete };
    this.messageCursors.delete(sessionId);
    this.messageCursors.set(sessionId, cursor);
    if (this.messageCursors.size > MAX_TRACKED_SESSIONS) {
      const oldest = this.messageCursors.keys().next().value;
      if (oldest !== undefined) this.messageCursors.delete(oldest);
    }
    return cursor;
  }

  private async request<T>(
    apiKey: string,
    path: string,
    options: { method: string; body?: Record<string, unknown> },
  ): Promise<T> {
    const response = await fetch(`${DEVIN_API_BASE}${path}`, {
      method: options.method,
      headers: {
        Authorization: `Bearer ${apiKey}`,
        Accept: 'application/json',
        ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: options.body ? JSON.stringify(options.body) : undefined,
    });

    const parsed = await parseJsonResponse<T>(response);

    if (!response.ok) {
      throw toCodingAgentApiError('Devin', response.status, parsed);
    }

    return parsed;
  }
}

/**
 * Devin sessions never "complete": a finished session sits in `running` +
 * `finished` (or `waiting_for_user`), then suspends for inactivity. All of
 * those hand off to the close loop as awaiting_pr.
 */
export function mapDevinStatus(
  status: string | undefined,
  detail: string | null | undefined,
  hasPullRequest: boolean,
): ImplementationRunStatus {
  switch (status) {
    case 'new':
    case 'claimed':
      return 'queued';
    case 'resuming':
      return 'running';
    case 'running':
      if (detail === 'finished') return 'awaiting_pr';
      // Devin asked a question. With a PR open, the work is done; without
      // one, keep waiting until the close loop gives up.
      if (detail === 'waiting_for_user') return hasPullRequest ? 'awaiting_pr' : 'running';
      return 'running';
    case 'exit':
      return 'awaiting_pr';
    case 'suspended':
      if (detail && (detail in BILLING_STOP_MESSAGES || detail === 'error')) return 'failed';
      return 'awaiting_pr';
    case 'error':
      return 'failed';
    default:
      return 'running';
  }
}

/**
 * Devin keeps reporting the previous turn (finished, exited, or suspended)
 * until it reads a new message, so a follow-up we just sent still looks done.
 * A running session with our message last hasn't replied yet. A stopped one
 * gets a few minutes to wake up, then the close loop takes over as usual.
 */
function isUnansweredFollowUp(session: DevinSession, latest: MessageCursor): boolean {
  if (!latest.complete || latest.last?.source !== 'user') return false;
  if (session.status === 'running') return true;
  const sentAt = toEpochMs(latest.last.created_at);
  return sentAt !== null && Date.now() - sentAt < FOLLOW_UP_PICKUP_MS;
}

/** Devin timestamps are epoch seconds; accept milliseconds too. */
function toEpochMs(value: number | undefined): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  return value < 1e12 ? value * 1000 : value;
}

function devinFailureMessage(session: DevinSession): string {
  const detail = session.status_detail ?? '';
  return BILLING_STOP_MESSAGES[detail] ?? 'The Devin session failed.';
}

/** Prefers an open PR, newest last as Devin appends them. */
function pickDevinPullRequest(
  pullRequests: DevinPullRequest[] | undefined,
): DevinPullRequest | null {
  const withUrl = (pullRequests ?? []).filter((pr) => pr.pr_url?.trim());
  const open = [...withUrl].reverse().find((pr) => (pr.pr_state ?? '').toLowerCase() !== 'closed');
  return open ?? withUrl[withUrl.length - 1] ?? null;
}

function isGoneSessionError(error: unknown): boolean {
  return (
    error instanceof CodingAgentApiError &&
    (error.status === 404 ||
      error.status === 410 ||
      (error.status === 409 && /archiv/i.test(error.message)))
  );
}

function sessionTitle(prompt: string): string {
  const firstLine = prompt.trim().split('\n')[0]?.trim() || 'Collabute implementation';
  return firstLine.length > TITLE_MAX ? `${firstLine.slice(0, TITLE_MAX - 1)}…` : firstLine;
}

/** `owner/name`, lowercased, from a GitHub URL or a host-prefixed repo path. */
function repoKey(url: string): string {
  return url
    .trim()
    .replace(/^https?:\/\//i, '')
    .replace(/^(www\.)?github\.com\//i, '')
    .replace(/\.git$/i, '')
    .replace(/\/+$/, '')
    .toLowerCase();
}
