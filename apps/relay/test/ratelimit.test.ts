import { describe, expect, it } from 'vitest';
import { BucketStore, consume, freshBucket, LIMITS } from '../src/ratelimit.js';

describe('consume', () => {
  it('allows the burst then refuses', () => {
    const limit = { ratePerSecond: 1, burst: 3 };
    const bucket = freshBucket(limit, 0);
    expect(consume(bucket, limit, 0)).toBe(true);
    expect(consume(bucket, limit, 0)).toBe(true);
    expect(consume(bucket, limit, 0)).toBe(true);
    expect(consume(bucket, limit, 0)).toBe(false);
  });

  it('refills at the configured rate', () => {
    const limit = { ratePerSecond: 2, burst: 2 };
    const bucket = freshBucket(limit, 0);
    consume(bucket, limit, 0);
    consume(bucket, limit, 0);
    expect(consume(bucket, limit, 0)).toBe(false);

    // half a second at 2/s gives exactly one token
    expect(consume(bucket, limit, 500)).toBe(true);
    expect(consume(bucket, limit, 500)).toBe(false);
  });

  it('never exceeds the burst', () => {
    const limit = { ratePerSecond: 100, burst: 2 };
    const bucket = freshBucket(limit, 0);
    consume(bucket, limit, 0);
    consume(bucket, limit, 0);
    // a minute later, still capped at burst
    consume(bucket, limit, 60_000);
    expect(bucket.tokens).toBeLessThanOrEqual(1);
  });

  it('ignores clock going backwards', () => {
    const limit = { ratePerSecond: 1, burst: 1 };
    const bucket = freshBucket(limit, 1000);
    expect(consume(bucket, limit, 1000)).toBe(true);
    expect(consume(bucket, limit, 500)).toBe(false);
  });
});

describe('BucketStore', () => {
  it('keys buckets independently', () => {
    const store = new BucketStore({ ratePerSecond: 1, burst: 1 });
    expect(store.take('a', 0)).toBe(true);
    expect(store.take('a', 0)).toBe(false);
    expect(store.take('b', 0)).toBe(true);
  });

  it('evicts the oldest entry at capacity', () => {
    const store = new BucketStore({ ratePerSecond: 1, burst: 1 }, 2);
    store.take('a', 0);
    store.take('b', 0);
    store.take('c', 0); // evicts 'a'
    expect(store.size).toBe(2);
    // 'a' is fresh again
    expect(store.take('a', 0)).toBe(true);
  });
});

describe('published limits', () => {
  it('match the reference relay', () => {
    // security whitepaper: 10 WS connects/min burst 3, 100 msg/s burst 150
    expect(LIMITS.wsConnect.burst).toBe(3);
    expect(LIMITS.wsConnect.ratePerSecond).toBeCloseTo(10 / 60);
    expect(LIMITS.message.burst).toBe(150);
    expect(LIMITS.message.ratePerSecond).toBe(100);
    expect(LIMITS.http.ratePerSecond).toBeCloseTo(100 / 60);
    expect(LIMITS.http.burst).toBe(20);
    expect(LIMITS.roomCreate.ratePerSecond).toBeCloseTo(5 / 60);
    expect(LIMITS.roomCreate.burst).toBe(2);
  });
});
