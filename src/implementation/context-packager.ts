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
  excerpts?: string[];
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

const ACCEPTANCE_HEADING_RE = /^#{1,6}\s*acceptance(?:\s+criteria)?\s*$/im;
const NEXT_HEADING_RE = /\n#{1,6}\s+\S/;
const NUMBERED_ITEM_RE = /^\s*\d+[.)]\s+(.+)$/;
const BULLET_ITEM_RE = /^\s*[-*]\s+(?!\[[ xX]\])(.+)$/;
const MAX_MEETING_EXCERPTS = 4;
const MAX_MEETING_EXCERPT_CHARS = 2000;
const MAX_MEETING_EXCERPT_CHUNK = 500;

export function extractAcceptanceCriteria(description: string | null | undefined): string[] {
  if (!description?.trim()) return [];

  const text = description.replace(/\r\n/g, '\n');
  const headingMatch = text.match(ACCEPTANCE_HEADING_RE);
  if (headingMatch && headingMatch.index !== undefined) {
    const after = text.slice(headingMatch.index + headingMatch[0].length);
    const nextHeading = after.search(NEXT_HEADING_RE);
    const section = (nextHeading >= 0 ? after.slice(0, nextHeading) : after).trim();
    const fromHeading = parseCriteriaItems(section);
    if (fromHeading.length) return fromHeading;
  }

  const checkboxes = [...text.matchAll(/^\s*[-*]\s+\[[ xX]\]\s+(.+)$/gm)]
    .map((match) => match[1]?.trim() ?? '')
    .filter(Boolean);
  if (checkboxes.length) return checkboxes;

  return extractTrailingNumberedList(text);
}

function parseCriteriaItems(section: string): string[] {
  const items: string[] = [];
  for (const line of section.split('\n')) {
    const checkbox = line.match(/^\s*[-*]\s+\[[ xX]\]\s+(.+)$/);
    if (checkbox?.[1]?.trim()) {
      items.push(checkbox[1].trim());
      continue;
    }
    const bullet = line.match(BULLET_ITEM_RE);
    if (bullet?.[1]?.trim()) {
      items.push(bullet[1].trim());
      continue;
    }
    const numbered = line.match(NUMBERED_ITEM_RE);
    if (numbered?.[1]?.trim()) {
      items.push(numbered[1].trim());
    }
  }
  return items;
}

function extractTrailingNumberedList(text: string): string[] {
  const lines = text.trimEnd().split('\n');
  const items: string[] = [];
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const numbered = lines[index].match(NUMBERED_ITEM_RE);
    if (numbered?.[1]?.trim()) {
      items.unshift(numbered[1].trim());
      continue;
    }
    if (items.length && lines[index].trim() === '') continue;
    break;
  }
  return items;
}

export function selectMeetingExcerpts(
  chunks: Array<{ text: string; startTime?: number | null }>,
  taskTitle: string,
): string[] {
  const sorted = [...chunks].sort(
    (left, right) => (left.startTime ?? Number.POSITIVE_INFINITY) - (right.startTime ?? Number.POSITIVE_INFINITY),
  );
  const words = taskTitle.toLowerCase().match(/[A-Za-z0-9]{3,}/g) ?? [];
  const matching = words.length
    ? sorted.filter((chunk) => {
        const haystack = chunk.text.toLowerCase();
        return words.some((word) => haystack.includes(word));
      })
    : [];
  const picked = (matching.length ? matching : sorted.slice(0, 2)).slice(0, MAX_MEETING_EXCERPTS);

  const excerpts: string[] = [];
  let used = 0;
  for (const chunk of picked) {
    const remaining = MAX_MEETING_EXCERPT_CHARS - used;
    if (remaining <= 0) break;
    const trimmed = chunk.text.trim();
    if (!trimmed) continue;
    const budget = Math.min(MAX_MEETING_EXCERPT_CHUNK, remaining);
    const excerpt = trimmed.length > budget ? trimmed.slice(0, budget).trim() : trimmed;
    if (!excerpt) continue;
    excerpts.push(excerpt);
    used += excerpt.length;
  }
  return excerpts;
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
  // Collabute-native tasks carry a collabute:// link the vendor agent cannot open.
  if (input.task.externalUrl && /^https?:\/\//i.test(input.task.externalUrl)) {
    lines.push(`Issue URL: ${input.task.externalUrl}`);
  }
  if (input.task.description?.trim()) {
    lines.push('', '## Task description', input.task.description.trim());
  } else {
    lines.push('', 'No additional task description was available. Use the title as the spec.');
  }

  const acceptance = extractAcceptanceCriteria(input.task.description);
  lines.push('', '## Acceptance criteria');
  if (acceptance.length) {
    for (const item of acceptance) {
      lines.push(`- ${item}`);
    }
  } else {
    lines.push(
      'No acceptance criteria were specified. Treat the title as the spec and keep the change small.',
    );
  }

  if (input.meeting) {
    lines.push('', '## Meeting context');
    if (input.meeting.title) {
      lines.push(`Meeting: ${input.meeting.title}`);
    }
    if (input.meeting.summary?.trim()) {
      lines.push(input.meeting.summary.trim());
    }
    if (input.meeting.excerpts?.length) {
      lines.push('', '## Meeting excerpts');
      for (const excerpt of input.meeting.excerpts) {
        lines.push(`- ${excerpt}`);
      }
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
