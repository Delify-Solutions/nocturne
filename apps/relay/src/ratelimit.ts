/**
 * Token bucket, in memory.
 *
 * The real relay's published limits (security whitepaper):
 *   HTTP           100/min, burst  20, per IP
 *   WS connect      10/min, burst   3, per IP
 *   Messages       100/sec, burst 150, per connection
 *   Room creation    5/min, burst   2, per device
 *
 * A Worker instance sees only a fraction of the traffic for an IP, so these are
 * per-instance buckets. That undercounts across colos, which is the safe
 * direction: we may allow slightly more than the published rate, never less.
 */

export interface Bucket {
  tokens: number;
  lastRefillMs: number;
}

export interface Limit {
  /** Sustained rate, tokens per second. */
  ratePerSecond: number;
  /** Maximum tokens stored, i.e. the burst size. */
  burst: number;
}

export const LIMITS = {
  http: { ratePerSecond: 100 / 60, burst: 20 },
  wsConnect: { ratePerSecond: 10 / 60, burst: 3 },
  message: { ratePerSecond: 100, burst: 150 },
  roomCreate: { ratePerSecond: 5 / 60, burst: 2 },
} as const satisfies Record<string, Limit>;

/**
 * Consume one token. Returns true when the caller may proceed.
 *
 * Mutates the bucket in place — the caller owns its storage.
 */
export function consume(bucket: Bucket, limit: Limit, nowMs: number): boolean {
  const elapsedSec = Math.max(0, (nowMs - bucket.lastRefillMs) / 1000);
  if (elapsedSec > 0) {
    bucket.tokens = Math.min(limit.burst, bucket.tokens + elapsedSec * limit.ratePerSecond);
    bucket.lastRefillMs = nowMs;
  }
  if (bucket.tokens < 1) return false;
  bucket.tokens -= 1;
  return true;
}

export function freshBucket(limit: Limit, nowMs: number): Bucket {
  return { tokens: limit.burst, lastRefillMs: nowMs };
}

/**
 * Bounded map with age-based eviction.
 *
 * A Worker is short-lived, but a hot instance can accumulate buckets for every
 * IP it has ever seen. Cap the map and drop the oldest entries rather than grow
 * without bound.
 */
export class BucketStore {
  private readonly buckets = new Map<string, Bucket>();
  private readonly limit: Limit;
  private readonly capacity: number;

  constructor(limit: Limit, capacity = 4096) {
    this.limit = limit;
    this.capacity = capacity;
  }

  take(key: string, nowMs: number): boolean {
    let bucket = this.buckets.get(key);
    if (!bucket) {
      if (this.buckets.size >= this.capacity) {
        const oldest = this.buckets.keys().next();
        if (!oldest.done) this.buckets.delete(oldest.value);
      }
      bucket = freshBucket(this.limit, nowMs);
      this.buckets.set(key, bucket);
    }
    return consume(bucket, this.limit, nowMs);
  }

  get size(): number {
    return this.buckets.size;
  }
}
