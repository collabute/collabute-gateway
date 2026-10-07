import type { LaunchCodingAgentInput } from './adapter.types';

/**
 * Appends the issue and PR links a vendor agent can actually open. Internal
 * `collabute://` task links mean nothing outside Collabute, so they are dropped.
 */
export function buildLaunchPrompt(input: LaunchCodingAgentInput, extraLines: string[] = []): string {
  const lines = [
    isWebUrl(input.issueUrl) ? `Related issue: ${input.issueUrl}` : null,
    input.prUrl ? `Existing pull request: ${input.prUrl}` : null,
    ...extraLines,
  ].filter((line): line is string => Boolean(line));
  return lines.length > 0 ? `${input.prompt}\n\n${lines.join('\n')}` : input.prompt;
}

function isWebUrl(value: string | null | undefined): value is string {
  return Boolean(value && /^https?:\/\//i.test(value));
}
