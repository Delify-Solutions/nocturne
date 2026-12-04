# Nocturne

A working reimplementation of the architecture documented in
[nocturne-teardown](https://github.com/Delify-Solutions/nocturne-teardown),
built for **Cloudflare Workers**.

Status: **the relay runs.** Everything else is scaffolding with tests.

---

## What is here

```
apps/relay/          Cloudflare Worker + Durable Object — the signalling relay
packages/schema/     FlatBuffers → TypeScript, generated from the teardown's schema
```

### The relay

```
Worker (stateless)                       Durable Object (one per room)
  /ws   websocket upgrade  ────────────►  Room
  /health                                 ├─ roster: peerId → {deviceId, role, socketGen}
                                          ├─ sockets: peerId → WebSocket
                                          └─ relay: verify frame, read type byte, forward
```

- **Byte-exact forwarding.** The relay never decodes a payload. It reads one
  byte — the FlatBuffers union discriminant — checks the frame is structurally
  sound, and passes the original buffer to the other peer. That is what makes the
  reference implementation fit 3 375 live connections in 119 MB, and the design
  carries over.
- **Durable Object per room.** A Worker isolate is ephemeral and not unique per
  room, so room state cannot live in a Worker. `idFromName(roomId)` gives exactly
  one object for a room, which is the guarantee a roster needs.
- **Socket generations.** Every new socket for a peer increments `socketGen`, and
  a closing socket only evicts the peer when its generation still matches. This
  is the same mechanism the reference relay exposes as `socketGen`, and it is what
  stops a stale socket from tearing down a resumed session.
- **Rate limits as published.** 10 WS connects/min (burst 3) per IP, 100 msg/s
  (burst 150) per room, 100 HTTP req/min (burst 20). Token buckets, in memory,
  documented in `apps/relay/src/ratelimit.ts`.

### What it deliberately does not do

No authentication, no persistence, no media, no history. Anonymous joins are
refused unless `ALLOW_ANONYMOUS=1`, so the default deployment is closed rather
than silently open.

---

## Run it

```bash
npm install
npm test                       # 24 tests, no network needed

# local relay
cd apps/relay
printf 'ALLOW_ANONYMOUS=1\n' > .dev.vars
npm run dev                    # http://localhost:8787

# integration suite against that relay
node test/integration.mjs
```

Integration output:

```
PASS  byte-exact relay                                     type=24 len=21
PASS  text frame refused                                   code=1003
PASS  malformed frame refused                              code=4400
PASS  union NONE refused                                   code=4400
PASS  rooms are isolated                                   no cross-room traffic
```

### Deploy

```bash
npx wrangler login
cd apps/relay && npm run deploy
```

Not deployed here: no Cloudflare account is authenticated in this environment.
`wrangler.toml` is complete and the worker runs under `wrangler dev --local`.

---

## The type-byte problem, stated plainly

`apps/relay/src/protocol.ts` maps 45 message names to discriminants `1..45`. The
**order** comes from the reference binary's name pool, which is FlatBuffers
declaration order. The **values** are therefore a hypothesis:

- Probing the live reference relay with discriminants 1, 24, 25 and 45 produced
  four different behaviours, so the field is being read where we think it is.
- But 24 (`HelloMessage` by our mapping) returns a verifier error while 1 returns
  a real reply — so at least one mapping is wrong.

The relay is written so this is a one-line change:

```ts
export const ROOT_TYPE_FIELD_INDEX = 1;   // slot in the root table
```

`MessageType` is a flat object; correcting it does not touch routing logic.
`docs/16-EMPIRICAL-PROBE.md` in the teardown repo records the experiment that
produced this state.

---

## Tests

**22 unit tests** — frame reader (8), rate limiter (7), protocol constants (7).
The frame reader is fuzzed with 500 pseudo-random buffers and must always raise
`FrameError`, never crash or silently pass.

**2 schema tests** — a `Hello` message round-trips through the generated
TypeScript, and `MessagePayload.HelloMessage === 24`.

**5 integration tests** — real WebSockets against a locally running worker,
covering byte-exact relay, the three refusal paths, and room isolation.

---

## Roadmap

| Piece | State |
|---|---|
| Signalling relay (Worker + Durable Object) | **done, tested** |
| Schema → TypeScript | **done, tested** |
| Confirming the discriminant mapping | blocked on one captured frame |
| Device-bound JWT auth | not started |
| Presence hub (subscribe / batch / relay-signed entries) | not started |
| TURN credential issuing | not started |
| Session resume across socket loss | partially — generation tracking exists, resume window does not |
| Native host/client | out of scope here; see the teardown repo |

The honest summary: the relay is a real, tested piece of infrastructure. The
product around it is not.

---

## Layout notes

`packages/schema/src/remio/` is **generated**. Regenerate with:

```bash
cd packages/schema && npm run generate
```

`flatc --ts` writes one file per type — 291 files. That is upstream behaviour, not
a choice; the module entry points re-export the useful names.

## Licence

MIT. See [LICENSE](LICENSE).
