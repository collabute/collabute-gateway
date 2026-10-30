import { z } from 'zod';

/**
 * Contract for AGENT_MESSAGE inbox items: a message an agent (Flow, or the
 * user's own agent connected over MCP) leaves in the user's Activity › Inbox.
 * The desktop app and meeting-service build against this shape, so changes
 * here are breaking changes for them.
 */
export const AGENT_MESSAGE_TITLE_MAX = 120;
export const AGENT_MESSAGE_BODY_MAX = 2000;
export const AGENT_MESSAGE_ACTION_URL_MAX = 2048;
export const AGENT_LABEL_MAX = 80;

export const AGENT_MESSAGE_PRIORITIES = ['normal', 'high'] as const;
export type AgentMessagePriority = (typeof AGENT_MESSAGE_PRIORITIES)[number];

/**
 * An app-relative path (`/meetings/abc`), a `collabute://` deep link, or an
 * `https://` URL. Protocol-relative `//host` paths and every other scheme
 * (`http:`, `javascript:`, `file:` …) are rejected.
 */
export function isAllowedAgentActionUrl(value: string): boolean {
  if (value.length === 0 || value.length > AGENT_MESSAGE_ACTION_URL_MAX) return false;
  // oxlint-disable-next-line no-control-regex
  if (/[\s\u0000-\u001f\u007f\\]/.test(value)) return false;

  if (value.startsWith('/')) return !value.startsWith('//');

  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.protocol === 'https:') return url.hostname.length > 0;
  return url.protocol === 'collabute:';
}

export const agentMessageTitleSchema = z.string().trim().min(1).max(AGENT_MESSAGE_TITLE_MAX);

export const agentMessageBodySchema = z
  .string()
  .trim()
  .max(AGENT_MESSAGE_BODY_MAX)
  .transform((value) => (value.length > 0 ? value : undefined));

export const agentMessageActionUrlSchema = z
  .string()
  .trim()
  .refine(isAllowedAgentActionUrl, {
    message: 'actionUrl must be an app path starting with "/", a collabute:// URL, or an https:// URL',
  });

export const agentMessagePrioritySchema = z.enum(AGENT_MESSAGE_PRIORITIES);

export const agentMessageMetadataSchema = z
  .object({
    agent: z
      .object({
        id: z.string().trim().min(1).max(200),
        label: z.string().trim().min(1).max(AGENT_LABEL_MAX),
      })
      .strict(),
    priority: agentMessagePrioritySchema,
  })
  .strict();

export type AgentMessageMetadata = z.infer<typeof agentMessageMetadataSchema>;

/** Arguments of the `notify.user` MCP tool. The agent's identity is not an input. */
export const notifyUserArgsSchema = z
  .object({
    title: agentMessageTitleSchema,
    body: agentMessageBodySchema.optional(),
    actionUrl: agentMessageActionUrlSchema.optional(),
    priority: agentMessagePrioritySchema.default('normal'),
  })
  .strict();

export type NotifyUserArgs = z.infer<typeof notifyUserArgsSchema>;
