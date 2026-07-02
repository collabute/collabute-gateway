interface TtlCacheOptions {
  /** Time-to-live per entry in milliseconds. 0 disables the cache entirely. */
  ttlMs: number;
  /** Maximum number of entries; least-recently-used entries are evicted. */
  maxEntries: number;
}

interface CacheEntry<V> {
  value: V;
  expiresAt: number;
}

/**
 * In-memory TTL cache with LRU eviction, designed for request-path caching.
 *
 * No timers: expiry is checked lazily on `get`, so instances never keep the
 * event loop alive. Recency is tracked via Map insertion order (entries are
 * re-inserted on read).
 */
export class TtlCache<K, V> {
  private readonly entries = new Map<K, CacheEntry<V>>();
  private readonly enabled: boolean;

  constructor(private readonly options: TtlCacheOptions) {
    this.enabled = Number.isFinite(options.ttlMs) && options.ttlMs > 0;
  }

  get(key: K): V | undefined {
    if (!this.enabled) return undefined;

    const entry = this.entries.get(key);
    if (!entry) return undefined;

    if (Date.now() >= entry.expiresAt) {
      this.entries.delete(key);
      return undefined;
    }

    // Refresh recency for LRU eviction.
    this.entries.delete(key);
    this.entries.set(key, entry);
    return entry.value;
  }

  set(key: K, value: V): void {
    if (!this.enabled) return;

    this.entries.delete(key);
    this.entries.set(key, { value, expiresAt: Date.now() + this.options.ttlMs });

    if (this.entries.size > this.options.maxEntries) {
      const oldestKey = this.entries.keys().next().value as K;
      this.entries.delete(oldestKey);
    }
  }

  delete(key: K): void {
    this.entries.delete(key);
  }

  clear(): void {
    this.entries.clear();
  }

  get size(): number {
    return this.entries.size;
  }
}
