import type { CodingAgentProvider, RepoBinding } from '@/database/schema';

const GITHUB_REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

export interface ImplementationTaskSnapshot {
  id: string;
  title: string;
  description: string | null;
  externalKey: string | null;
  externalUrl: string | null;
  providerType: string | null;
  projectId: string | null;
  meetingId: string | null;
}

export interface PackedMeetingContext {
  id: string;
  title: string | null;
  summary: string | null;
}

export interface RepoBindingHints {
  linearTeamId?: string | null;
  jiraProjectId?: string | null;
}

export function normalizeRepoFullName(repo: string): string | null {
  const trimmed = repo.trim();
  if (!trimmed) return null;

  const withoutGit = trimmed.replace(/\.git$/i, '');
  try {
    const url = new URL(withoutGit);
    if (url.hostname === 'github.com' || url.hostname === 'www.github.com') {
      const [owner, name] = url.pathname.replace(/^\//, '').split('/');
      if (owner && name) {
        const candidate = `${owner}/${name}`;
        return GITHUB_REPO_RE.test(candidate) ? candidate : null;
      }
      return null;
    }
  } catch {
    // not a URL — fall through to owner/name
  }

  return GITHUB_REPO_RE.test(withoutGit) ? withoutGit : null;
}

export function githubRepoUrl(repoFullName: string): string {
  return `https://github.com/${repoFullName}`;
}

/**
 * Org-level bindings (no team/project/folder) are safe defaults.
 * Team- or project-scoped bindings are only used on an exact hint match.
 * Never pick an unrelated scoped binding — that would guess the repo.
 */
export function selectRepoBinding(
  bindings: RepoBinding[],
  hints: RepoBindingHints,
): RepoBinding | null {
  if (hints.linearTeamId) {
    const teamMatch = bindings.find((binding) => binding.linearTeamId === hints.linearTeamId);
    if (teamMatch) return teamMatch;
  }

  if (hints.jiraProjectId) {
    const projectMatch = bindings.find((binding) => binding.jiraProjectId === hints.jiraProjectId);
    if (projectMatch) return projectMatch;
  }

  const unscoped = bindings.filter(
    (binding) => !binding.linearTeamId && !binding.jiraProjectId && !binding.folderId,
  );
  // Two org-wide bindings is still a guess — require an exact scoped match or
  // a single unscoped default.
  return unscoped.length === 1 ? unscoped[0] : null;
}

export function bindingHintsForTask(task: ImplementationTaskSnapshot): RepoBindingHints {
  if (task.providerType === 'LINEAR') {
    return { linearTeamId: task.projectId };
  }
  if (task.providerType === 'JIRA') {
    return { jiraProjectId: task.projectId };
  }
  return {};
}

export function resolvePreferredProvider(input: {
  requested?: CodingAgentProvider;
  binding?: RepoBinding | null;
}): CodingAgentProvider | null {
  return input.requested ?? input.binding?.preferredProvider ?? null;
}

/**
 * Never guess `main`. Use the request branch, or the single binding that
 * already selected the repo. Multiple bindings for the same repo still require
 * an explicit branch.
 */
export function resolveImplementationBaseBranch(input: {
  requestedBranch?: string;
  requestedRepo?: string | null;
  selectedBinding: RepoBinding | null;
  bindings: RepoBinding[];
}): string | null {
  const requested = input.requestedBranch?.trim();
  if (requested) return requested;

  if (input.selectedBinding?.baseBranch.trim()) {
    return input.selectedBinding.baseBranch.trim();
  }

  if (input.requestedRepo) {
    const matching = input.bindings.filter(
      (binding) => binding.repoFullName === input.requestedRepo,
    );
    if (matching.length === 1 && matching[0].baseBranch.trim()) {
      return matching[0].baseBranch.trim();
    }
  }

  return null;
}

export function buildImplementationPrompt(input: {
  task: ImplementationTaskSnapshot;
  repoFullName: string;
  baseBranch: string;
  meeting?: PackedMeetingContext | null;
  memoryAddendum?: string | null;
  mcpUrl?: string | null;
  prUrl?: string | null;
}): string {
  const lines: string[] = [
    `Implement this task in ${input.repoFullName} (base branch: ${input.baseBranch}).`,
    '',
    `Title: ${input.task.title}`,
  ];

  if (input.task.externalKey) {
    lines.push(`Task key: ${input.task.externalKey}`);
  }
  if (input.task.externalUrl) {
    lines.push(`Issue URL: ${input.task.externalUrl}`);
  }
  if (input.task.description?.trim()) {
    lines.push('', '## Task description', input.task.description.trim());
  } else {
    lines.push('', 'No additional task description was available. Use the title as the spec.');
  }

  if (input.meeting) {
    lines.push('', '## Meeting context');
    if (input.meeting.title) {
      lines.push(`Meeting: ${input.meeting.title}`);
    }
    if (input.meeting.summary?.trim()) {
      lines.push(input.meeting.summary.trim());
    }
  }

  if (input.memoryAddendum?.trim()) {
    lines.push('', '## Organization memory', input.memoryAddendum.trim());
  }

  if (input.mcpUrl) {
    lines.push(
      '',
      `Collabute MCP is available at ${input.mcpUrl}. Use it for meeting, task, and memory context when needed.`,
    );
  }

  if (input.prUrl) {
    lines.push(
      '',
      '## Existing pull request',
      `Address review comments on ${input.prUrl}.`,
      `Continue on branch ${input.baseBranch}. Update that pull request; do not open a second one.`,
    );
  }

  lines.push(
    '',
    '## Constraints',
    input.prUrl
      ? 'Update the existing pull request when the follow-up work is ready.'
      : 'Open a pull request when the work is ready.',
    'Do not merge the pull request. Leave it open for human review.',
    'Do not force-push or delete protected branches.',
  );

  return lines.join('\n');
}
