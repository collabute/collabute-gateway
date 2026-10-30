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

export const FALLBACK_AGENT_LABEL = 'Connected agent';

/**
 * Look-alikes folded onto the Latin letter they imitate, used only to compare
 * a label against the reserved names. Keys are lower case: labels are
 * lower-cased before folding. Neither reserved name has an `i`, so `i` and
 * everything shaped like it (`I`, `1`, `|`) folds onto `l`.
 */
const AGENT_LABEL_CONFUSABLES: Readonly<Record<string, string>> = {
  // Cyrillic
  а: 'a', в: 'b', ь: 'b', с: 'c', ԁ: 'd', е: 'e', ё: 'e', ҽ: 'e', ғ: 'f', һ: 'h', і: 'l',
  ї: 'l', ј: 'j', к: 'k', ӏ: 'l', м: 'm', п: 'n', о: 'o', р: 'p', ԛ: 'q', ѕ: 's', т: 't',
  ц: 'u', ѵ: 'v', ԝ: 'w', ш: 'w', щ: 'w', ѡ: 'w', х: 'x', у: 'y', ү: 'y',
  // Greek
  α: 'a', β: 'b', ϲ: 'c', ε: 'e', ϝ: 'f', η: 'n', ι: 'l', κ: 'k', ν: 'v', ο: 'o', ρ: 'p',
  τ: 't', υ: 'u', ω: 'w', χ: 'x', γ: 'y', ϳ: 'j',
  // Armenian, Coptic, Canadian syllabics
  ա: 'w', օ: 'o', ս: 'u', ⲟ: 'o', ᖴ: 'f',
  // Latin small capitals and extended letters
  ᴀ: 'a', ɑ: 'a', ʙ: 'b', ƀ: 'b', ɓ: 'b', ᴄ: 'c', ƈ: 'c', ȼ: 'c', ᴇ: 'e', ɛ: 'e', ɇ: 'e',
  ꜰ: 'f', ƒ: 'f', ꞙ: 'f', ɡ: 'g', i: 'l', ı: 'l', ɩ: 'l', ʟ: 'l', ł: 'l', ƚ: 'l', ɫ: 'l',
  ɬ: 'l', ɭ: 'l', ǀ: 'l', ᴏ: 'o', ø: 'o', ɵ: 'o', ᴛ: 't', ƫ: 't', ƭ: 't', ŧ: 't', ᴜ: 'u',
  ʉ: 'u', ᴡ: 'w', ɯ: 'w',
  // Digits and symbols
  '0': 'o', '1': 'l', '|': 'l',
};

/** ZWJ and ZWNJ: kept in the displayed label (emoji sequences, Persian and Indic names). */
const AGENT_LABEL_JOINERS = /[\u200C\u200D]/gu;

/** Breaks between camel-case words and between letters and digits: `FlowBot`, `Flow2`. */
const AGENT_LABEL_WORD_BREAKS = /(?<=\p{Ll})(?=\p{Lu})|(?<=\p{L})(?=\p{N})|(?<=\p{N})(?=\p{L})/gu;

/** A run of single letters split by spaces or punctuation: `F l o w`, `F.l.o.w`. */
const AGENT_LABEL_SPACED_LETTERS =
  /(?<![\p{L}\p{N}])\p{L}(?:[^\p{L}\p{N}]+\p{L})+(?![\p{L}\p{N}])/gu;

/** `flow` as a word; `collabute` is matched anywhere in the letters of a label. */
const RESERVED_FLOW_PATTERN = /(?<![\p{L}\p{N}])flow(?![\p{L}\p{N}])/u;
const RESERVED_COLLABUTE = 'collabute';

/**
 * The display form of an agent label: NFKC, format, control and default
 * ignorable characters (zero-width, bidi overrides, Hangul fillers …) removed
 * except ZWJ and ZWNJ, whitespace collapsed.
 */
export function normalizeAgentLabel(raw: string): string {
  return raw
    .normalize('NFKC')
    .replace(/(?![\u200C\u200D])[\p{Cf}\p{Default_Ignorable_Code_Point}]/gu, '')
    .replace(/\s+/gu, ' ')
    .replace(/\p{Cc}/gu, '')
    .trim();
}

function foldAgentLabel(label: string): string {
  const lower = label.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '');
  return Array.from(lower, (char) => AGENT_LABEL_CONFUSABLES[char] ?? char).join('');
}

/** True when a word mixes Latin letters with letters or digits of another script (`Flօw`). */
function mixesLatinWithAnotherScript(label: string): boolean {
  return label
    .split(/[^\p{L}\p{M}\p{N}]+/u)
    .some(
      (word) =>
        /\p{Script=Latin}/u.test(word) && /(?![\p{Script=Latin}0-9])[\p{L}\p{Nd}]/u.test(word),
    );
}

/**
 * The forms a label is compared in: as written and with camel-case and digit
 * breaks, each folded, with and without runs of spaced single letters joined.
 */
function agentLabelComparisonForms(label: string): string[] {
  const forms = new Set<string>();
  for (const variant of [label, label.replace(AGENT_LABEL_WORD_BREAKS, ' ')]) {
    const folded = foldAgentLabel(variant);
    const joined = folded.replace(AGENT_LABEL_SPACED_LETTERS, (run) => run.replace(/\P{L}/gu, ''));
    forms.add(folded.replace(/vv/g, 'w'));
    forms.add(joined.replace(/vv/g, 'w'));
  }
  return [...forms];
}

/** True when a label names Flow or Collabute, including look-alike spellings. */
export function isReservedAgentLabel(label: string): boolean {
  const base = normalizeAgentLabel(label).replace(AGENT_LABEL_JOINERS, '');
  if (mixesLatinWithAnotherScript(base)) return true;
  return agentLabelComparisonForms(base).some(
    (form) =>
      RESERVED_FLOW_PATTERN.test(form) || form.replace(/\P{L}/gu, '').includes(RESERVED_COLLABUTE),
  );
}

/**
 * The label an agent message is signed with: the first non-empty candidate,
 * normalised and cut to AGENT_LABEL_MAX. A label that impersonates Flow or
 * Collabute becomes FALLBACK_AGENT_LABEL.
 */
export function resolveAgentLabel(...candidates: Array<string | null | undefined>): string {
  for (const candidate of candidates) {
    const label = Array.from(normalizeAgentLabel(candidate ?? ''))
      .slice(0, AGENT_LABEL_MAX)
      .join('')
      .trim();
    if (!label) continue;
    // Check the label exactly as displayed, and again without the joiners it keeps.
    const reserved =
      isReservedAgentLabel(label) || isReservedAgentLabel(label.replace(AGENT_LABEL_JOINERS, ''));
    return reserved ? FALLBACK_AGENT_LABEL : label;
  }
  return FALLBACK_AGENT_LABEL;
}

export const AGENT_MESSAGE_PRIORITIES = ['normal', 'high'] as const;
export type AgentMessagePriority = (typeof AGENT_MESSAGE_PRIORITIES)[number];

/** Desktop deep-link schemes: PROD and the DEV build. */
const AGENT_ACTION_URL_APP_PROTOCOLS: ReadonlySet<string> = new Set(['collabute:', 'collabute-dev:']);

/**
 * An app-relative path (`/meetings/abc`), a `collabute://` (or DEV
 * `collabute-dev://`) deep link, or an `https://` URL. Protocol-relative
 * `//host` paths, URLs carrying credentials (`https://collabute.ai@evil.example/`)
 * and every other scheme (`http:`, `javascript:`, `file:` …) are rejected.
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
  if (url.username || url.password) return false;
  if (url.protocol === 'https:') return url.hostname.length > 0;
  return AGENT_ACTION_URL_APP_PROTOCOLS.has(url.protocol);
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
    message:
      'actionUrl must be an app path starting with "/", a collabute:// URL, or an https:// URL without credentials',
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
    priority: agentMessagePrioritySchema.default('normal'),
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
