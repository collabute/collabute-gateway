import type {
  MemoryEmbedOptions,
  MemoryEmbedder,
} from '@/intelligence/user-memory/user-memory.types';

/**
 * MemoryEmbedder for unit tests. A text's vector is the one registered for
 * the first key it contains (case-insensitive), else `fallback`; vectors are
 * compared by cosine, so any length works. `fail` rejects every call (or the
 * calls `failWhen` picks), and `delayMs` answers late through setTimeout
 * (fake timers apply), rejecting early when the call's signal aborts.
 */
export class FakeMemoryEmbedder implements MemoryEmbedder {
  available = true;
  fail = false;
  /** Rejects the calls whose texts this returns true for. */
  failWhen?: (texts: string[]) => boolean;
  delayMs = 0;
  /** Every embedBatch call, in order. */
  calls: string[][] = [];
  /** The options of every call, in order. */
  options: MemoryEmbedOptions[] = [];
  /** Calls whose signal aborted before they answered. */
  aborted = 0;
  fallback = [0, 0, 0, 0, 0, 0, 0, 1];

  constructor(private readonly vectors: Array<[string, number[]]> = []) {}

  isAvailable(): boolean {
    return this.available;
  }

  async embedBatch(texts: string[], options: MemoryEmbedOptions = {}): Promise<number[][]> {
    this.calls.push(texts);
    this.options.push(options);
    if (this.delayMs > 0) await this.wait(options.signal);
    if (this.fail || this.failWhen?.(texts)) throw new Error('embedding provider down');
    return texts.map((text) => this.vectorFor(text));
  }

  vectorFor(text: string): number[] {
    const lower = text.toLowerCase();
    return this.vectors.find(([key]) => lower.includes(key.toLowerCase()))?.[1] ?? this.fallback;
  }

  private wait(signal: AbortSignal | undefined): Promise<void> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(resolve, this.delayMs);
      signal?.addEventListener('abort', () => {
        clearTimeout(timer);
        this.aborted += 1;
        reject(new Error('aborted'));
      });
    });
  }
}

/** The query direction the vectors below are measured against. */
export const BASE_VECTOR = [1, 0, 0, 0, 0, 0, 0, 0];

/**
 * A unit vector at `similarity` cosine to BASE_VECTOR. Vectors on different
 * axes (1..6) have cosine `a * b` to each other, so they stay apart.
 */
export function vectorAt(similarity: number, axis = 1): number[] {
  const vector = [similarity, 0, 0, 0, 0, 0, 0, 0];
  vector[axis] = Math.sqrt(1 - similarity * similarity);
  return vector;
}
