import type { MemoryEmbedder } from '@/intelligence/user-memory/user-memory.types';

/**
 * MemoryEmbedder for unit tests. A text's vector is the one registered for
 * the first key it contains (case-insensitive), else `fallback`; vectors are
 * compared by cosine, so any length works. `fail` rejects every call and
 * `delayMs` answers late, to test timeouts.
 */
export class FakeMemoryEmbedder implements MemoryEmbedder {
  available = true;
  fail = false;
  delayMs = 0;
  /** Every embedBatch call, in order. */
  calls: string[][] = [];
  fallback = [0, 0, 0, 0, 0, 0, 0, 1];

  constructor(private readonly vectors: Array<[string, number[]]> = []) {}

  isAvailable(): boolean {
    return this.available;
  }

  async embedBatch(texts: string[]): Promise<number[][]> {
    this.calls.push(texts);
    if (this.delayMs > 0) await new Promise((resolve) => setTimeout(resolve, this.delayMs));
    if (this.fail) throw new Error('embedding provider down');
    return texts.map((text) => this.vectorFor(text));
  }

  vectorFor(text: string): number[] {
    const lower = text.toLowerCase();
    return this.vectors.find(([key]) => lower.includes(key.toLowerCase()))?.[1] ?? this.fallback;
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
