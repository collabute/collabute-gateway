/**
 * Small pure mappers from stored rows to trail inputs. Kept out of the
 * service so they're tested on their own.
 */

const QUOTE_MAX = 220;

/** A Slack message link from a channel id and message ts. */
export function slackMessageUrl(
  channelId: string | null | undefined,
  messageTs: string | null | undefined,
): string | null {
  const channel = channelId?.trim();
  const ts = messageTs?.trim();
  if (!channel || !ts || !/^\d+\.\d+$/.test(ts)) return null;
  return `https://slack.com/archives/${encodeURIComponent(channel)}/p${ts.replace('.', '')}`;
}

/** "#launch" for channels, the person's name otherwise. */
export function recipientLabel(name: string, recipientType: string): string {
  const trimmed = name.trim();
  if (recipientType === 'channel' && trimmed && !trimmed.startsWith('#')) return `#${trimmed}`;
  return trimmed;
}

/** Transcript snippets can be long; the trail shows one line or two. */
export function clipQuote(text: string | null | undefined, max = QUOTE_MAX): string | null {
  const flat = text?.replace(/\s+/g, ' ').trim();
  if (!flat) return null;
  if (flat.length <= max) return flat;
  const cut = flat.slice(0, max - 1);
  const lastSpace = cut.lastIndexOf(' ');
  return `${(lastSpace > max * 0.6 ? cut.slice(0, lastSpace) : cut).trimEnd()}…`;
}

export function readString(record: unknown, key: string): string | null {
  if (!record || typeof record !== 'object') return null;
  const value = (record as Record<string, unknown>)[key];
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

/** Values may be plain numbers or numeric objects with toNumber(). */
export function readNumber(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (value && typeof (value as { toNumber?: unknown }).toNumber === 'function') {
    const n = (value as { toNumber: () => number }).toNumber();
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

/** A decision row's fields as the trail needs them, or null if unusable. */
export function decisionFromRecord(props: Record<string, unknown>): {
  id: string;
  title: string;
  quote: string | null;
  segmentId: string | null;
  startTime: number | null;
} | null {
  const id = readString(props, 'id');
  const title = readString(props, 'title');
  if (!id || !title) return null;
  return {
    id,
    title,
    quote: clipQuote(readString(props, 'sourceQuote')),
    segmentId: readString(props, 'sourceSegmentId'),
    startTime: readNumber(props.sourceStartTime),
  };
}
