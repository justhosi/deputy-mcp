export const DEFAULT_CACHE_TTL_MS = 10 * 60 * 1000;

interface CacheEntry<V> {
  value: V;
  expiresAt: number;
}

/**
 * Simple in-memory TTL cache used for /v1/me and /v1/my/setup (never shifts).
 */
export class TtlCache<K, V> {
  private readonly store = new Map<K, CacheEntry<V>>();
  private readonly ttlMs: number;
  private readonly nowFn: () => number;

  constructor(ttlMs = DEFAULT_CACHE_TTL_MS, nowFn: () => number = () => Date.now()) {
    this.ttlMs = ttlMs;
    this.nowFn = nowFn;
  }

  get(key: K): V | undefined {
    const entry = this.store.get(key);
    if (!entry) {
      return undefined;
    }
    if (this.nowFn() >= entry.expiresAt) {
      this.store.delete(key);
      return undefined;
    }
    return entry.value;
  }

  set(key: K, value: V): void {
    this.store.set(key, {
      value,
      expiresAt: this.nowFn() + this.ttlMs,
    });
  }

  delete(key: K): void {
    this.store.delete(key);
  }

  clear(): void {
    this.store.clear();
  }
}
