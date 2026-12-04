/**
 * Nocturne relay — a signalling relayer for a WebRTC remote-desktop protocol
 * reconstructed from Remio 4.0.
 *
 * Responsibilities, in order:
 *   1. accept a WebSocket at /ws
 *   2. rate-limit the connect (per IP)
 *   3. hand the socket to the Durable Object that owns the room
 *   4. never look inside a payload
 *
 * What it deliberately does not do: authenticate, store sessions, decode
 * media, or keep message history. The real relay's own numbers — 3 375 live
 * connections in 119.7 MB — only work if it is this thin.
 */

import { BucketStore, LIMITS } from './ratelimit.js';
import { messageTypeName, CloseCode } from './protocol.js';

export { Room } from './room.js';

interface Env {
  ROOM: DurableObjectNamespace;
  /** Set to "1" to allow unauthenticated room joins. */
  ALLOW_ANONYMOUS?: string;
  /** Multiplier applied to every rate limit. Tests only. */
  NOCTURNE_RL_SCALE?: string;
}

/**
 * Buckets live at module scope so they survive across requests on one isolate.
 *
 * They are created lazily on the first request because the scale factor comes
 * from the environment, which module scope cannot see. NOCTURNE_RL_SCALE raises
 * every limit by a factor; it exists for integration tests that open more
 * sockets than a person ever would. Production leaves it unset.
 */
let connectBuckets: BucketStore | null = null;
let httpBuckets: BucketStore | null = null;
let bucketsScale = 1;

function initBuckets(env: Env): void {
  if (connectBuckets) return;
  const n = Number(env.NOCTURNE_RL_SCALE ?? '1');
  bucketsScale = Number.isFinite(n) && n > 0 ? n : 1;
  connectBuckets = new BucketStore({
    ratePerSecond: LIMITS.wsConnect.ratePerSecond * bucketsScale,
    burst: Math.ceil(LIMITS.wsConnect.burst * bucketsScale),
  });
  httpBuckets = new BucketStore({
    ratePerSecond: LIMITS.http.ratePerSecond * bucketsScale,
    burst: Math.ceil(LIMITS.http.burst * bucketsScale),
  });
}

export default {
  async fetch(request: Request, env: Env, _ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    const now = Date.now();
    const ip = request.headers.get('CF-Connecting-IP') ?? 'unknown';
    initBuckets(env);

    if (url.pathname === '/health') {
      if (!httpBuckets!.take(ip, now)) return tooManyRequests();
      return json({
        status: 'ok',
        service: 'nocturne-relay',
        // Mirrors the shape of the reference relay's /health so an operator can
        // compare the two directly.
        version: '0.1.0',
        uptimeSeconds: uptimeSeconds(now),
        rooms: 'per-durable-object',
        roomsLive: 0,
        note: 'connection counts live in each Room object, not here',
      });
    }

    if (url.pathname === '/ws') {
      if (!connectBuckets!.take(ip, now)) {
        return tooManyRequests();
      }

      const roomId = url.searchParams.get('room');
      const peerId = url.searchParams.get('peer');
      const deviceId = url.searchParams.get('device');

      if (!roomId || !peerId || !deviceId) {
        return json(
          {
            error: 'missing parameters',
            required: ['room', 'peer', 'device'],
            optional: ['role'],
          },
          400,
        );
      }

      if (env.ALLOW_ANONYMOUS !== '1') {
        // The reference relay requires a device-bound JWT at this point. Until
        // the auth layer exists this route is closed by default rather than
        // silently open.
        return json({ error: 'anonymous joins are disabled', hint: 'set ALLOW_ANONYMOUS=1 in .dev.vars' }, 403);
      }

      const id = env.ROOM.idFromName(roomId);
      const stub = env.ROOM.get(id);

      // Forward the upgrade to the room; the room builds the socket pair.
      return stub.fetch(request);
    }

    if (url.pathname === '/') {
      return json({
        service: 'nocturne-relay',
        endpoints: { '/ws': 'WebSocket signalling', '/health': 'status' },
      });
    }

    return new Response('not found', { status: 404 });
  },
} satisfies ExportedHandler<Env>;

/**
 * Module-scope Date.now() is captured before workerd advances its clock in
 * local dev, which makes the first reported uptime astronomically large. Base
 * the timer on the first request instead, and clamp to zero so a clock that
 * jumps backwards cannot produce a negative duration.
 */
let START_MS = 0;
function uptimeSeconds(nowMs: number): number {
  if (START_MS === 0) START_MS = nowMs;
  return Math.max(0, Math.floor((nowMs - START_MS) / 1000));
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function tooManyRequests(): Response {
  return new Response(JSON.stringify({ error: 'rate limited' }), {
    status: 429,
    headers: { 'content-type': 'application/json', 'retry-after': '60' },
  });
}

// Re-exported so tests and the room module can format a close reason.
export { messageTypeName, CloseCode };
