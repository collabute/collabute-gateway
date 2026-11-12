import type { Logger } from '@nestjs/common';

/**
 * Runs `work` for at most `ms`. Resolves to its result, or null when it fails
 * or runs out of time. When time runs out, `signal` aborts, so a request
 * `work` started (e.g. to the embedding provider) is cancelled rather than
 * left running. `onError` hears about failures before the deadline;
 * `onTimeout` about the deadline.
 */
export async function withinBudget<T>(
  ms: number,
  work: (signal: AbortSignal) => Promise<T | null>,
  handlers: { onError: (error: unknown) => void; onTimeout?: () => void },
): Promise<T | null> {
  const controller = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => {
      controller.abort(new Error(`Timed out after ${ms} ms`));
      handlers.onTimeout?.();
      resolve(null);
    }, ms);
  });
  const run = Promise.resolve()
    .then(() => work(controller.signal))
    .catch((error: unknown) => {
      if (!controller.signal.aborted) handlers.onError(error);
      return null;
    });
  try {
    return await Promise.race([run, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

const SAFE_MESSAGE_MAX_CHARS = 160;

/**
 * A log-safe summary of an error: its name, code and the first line of its
 * message, cut short. Drizzle's query errors put the SQL and every parameter
 * (here a 1536-float vector and memory text) in the message, so for those the
 * underlying driver error is summarized instead, and any number list is
 * elided.
 */
export function safeErrorSummary(error: unknown): string {
  if (!(error instanceof Error)) return `non-error ${typeof error}`;
  const cause: unknown = (error as { cause?: unknown }).cause;
  // DrizzleQueryError keeps the name "Error"; its message starts like this.
  const failedQuery = error.message.startsWith('Failed query:');
  const inner = failedQuery ? (cause instanceof Error ? cause : null) : error;
  if (!inner) return 'Failed query (parameters omitted)';
  const code = (inner as { code?: unknown }).code;
  const firstLine = (inner.message.split('\n')[0] ?? '')
    .replace(/\[[-+0-9.,eE\s]*\]/g, '[…]')
    .replace(/[-+0-9.eE]+(?:\s*,\s*[-+0-9.eE]+){3,}/g, '…')
    .slice(0, SAFE_MESSAGE_MAX_CHARS);
  return `${inner.name}${typeof code === 'string' || typeof code === 'number' ? ` ${code}` : ''}: ${firstLine}`;
}

/** How often the ranking summary is logged at info level. */
const SUMMARY_INTERVAL_MS = 10 * 60 * 1000;

export type SemanticRankingOutcome = 'ranked' | 'timeout' | 'failed' | 'unavailable';

/**
 * Counts how chat reads ranked memories (by meaning, or by keywords after a
 * timeout, a failure or with embeddings unavailable) and logs the counts at
 * info level at most every 10 minutes, so production shows whether ranking
 * by meaning runs at all. Reads without a query aren't counted.
 */
export class SemanticRankingStats {
  private counts: Record<SemanticRankingOutcome, number> = {
    ranked: 0,
    timeout: 0,
    failed: 0,
    unavailable: 0,
  };
  private since: number;

  constructor(
    private readonly logger: Pick<Logger, 'log'>,
    private readonly now: () => number = Date.now,
  ) {
    this.since = now();
  }

  record(outcome: SemanticRankingOutcome): void {
    this.counts[outcome] += 1;
    const now = this.now();
    if (now - this.since < SUMMARY_INTERVAL_MS) return;
    const { ranked, timeout, failed, unavailable } = this.counts;
    this.logger.log(
      `Memory ranking by meaning over ${Math.round((now - this.since) / 60_000)} min: ` +
        `ranked=${ranked} timeout=${timeout} failed=${failed} unavailable=${unavailable}`,
    );
    this.counts = { ranked: 0, timeout: 0, failed: 0, unavailable: 0 };
    this.since = now;
  }

  snapshot(): Record<SemanticRankingOutcome, number> {
    return { ...this.counts };
  }
}
