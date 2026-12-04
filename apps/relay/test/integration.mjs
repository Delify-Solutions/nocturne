/**
 * Integration test against a locally running relay.
 *
 *   npx wrangler dev --local --port 8787 &
 *   node test/integration.mjs
 *
 * Requires ALLOW_ANONYMOUS=1 and NOCTURNE_RL_SCALE=100 in .dev.vars, because
 * the suite opens more sockets per minute than the production limiter allows.
 */
// minimal copy of the relay's reader, so this script has no build step
function readRoot(buf, idx) {
  const u16 = (o) => buf[o] | (buf[o+1] << 8);
  const u32 = (o) => (buf[o] | (buf[o+1]<<8) | (buf[o+2]<<16) | (buf[o+3]<<24)) >>> 0;
  const i32 = (o) => buf[o] | (buf[o+1]<<8) | (buf[o+2]<<16) | (buf[o+3]<<24);
  const tablePos = u32(0);
  const vt = tablePos - i32(tablePos);
  const slot = u16(vt + 4 + idx*2);
  return { type: slot === 0 ? null : buf[tablePos + slot] };
}

const room = 'test-room-2';
const mk = (peer, role) =>
  `ws://localhost:8787/ws?room=${room}&peer=${peer}&device=dev-${peer}&role=${role}`;

function open(url) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    ws.binaryType = 'arraybuffer';
    ws.onopen = () => resolve(ws);
    ws.onerror = () => reject(new Error('socket error ' + url));
    setTimeout(() => reject(new Error('open timeout')), 5000);
  });
}
function nextMessage(ws, ms = 4000) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('msg timeout')), ms);
    ws.onmessage = (ev) => { clearTimeout(t); resolve(ev.data); };
  });
}
function nextClose(ws, ms = 4000) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('close timeout')), ms);
    ws.onclose = (ev) => { clearTimeout(t); resolve({ code: ev.code, reason: ev.reason }); };
  });
}

function makeFrame(type, pad = 1) {
  const vtableLen = 4 + 2 * 2;
  const tableLen = 4 + 2 + pad;
  const buf = new Uint8Array(4 + vtableLen + tableLen);
  const dv = new DataView(buf.buffer);
  const tablePos = 4 + vtableLen;
  dv.setUint32(0, tablePos, true);
  dv.setUint16(4, vtableLen, true);
  dv.setUint16(6, tableLen, true);
  dv.setUint16(8, 0, true);
  dv.setUint16(10, 4, true);
  dv.setInt32(tablePos, tablePos - 4, true);
  buf[tablePos + 4] = type;
  return buf;
}

const results = [];

// 1. relay is byte-exact and the type survives
{
  const a = await open(mk('p1', 'host'));
  const b = await open(mk('p2', 'client'));
  const frame = makeFrame(24, 3);
  const p = nextMessage(b);
  a.send(frame);
  const got = new Uint8Array(await p);
  const type = readRoot(got, 1).type;
  const identical = got.length === frame.length && got.every((v, i) => v === frame[i]);
  results.push(['byte-exact relay', identical && type === 24, `type=${type} len=${got.length}`]);
  a.close(); b.close();
}

// 2. text frame -> 1003
{
  const a = await open(mk('p3', 'host'));
  const p = nextClose(a);
  a.send('{"type":"Hello"}');
  const { code } = await p;
  results.push(['text frame refused', code === 1003, `code=${code}`]);
}

// 3. malformed binary -> 4400
{
  const a = await open(mk('p4', 'host'));
  const p = nextClose(a);
  a.send(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]).buffer);
  const { code } = await p;
  results.push(['malformed frame refused', code === 4400, `code=${code}`]);
}

// 4. union NONE (type 0) -> 4400, a message with no payload cannot be routed
{
  const a = await open(mk('p5', 'host'));
  const p = nextClose(a);
  a.send(makeFrame(0).buffer);
  const { code } = await p;
  results.push(['union NONE refused', code === 4400, `code=${code}`]);
}

// 5. peer isolation: a third peer in another room sees nothing
{
  const a = await open(mk('p6', 'host'));
  const other = await open(`ws://localhost:8787/ws?room=other-room&peer=p7&device=d7&role=client`);
  let leaked = false;
  other.onmessage = () => { leaked = true; };
  const b = await open(mk('p8', 'client'));
  const p = nextMessage(b);
  a.send(makeFrame(12).buffer);
  await p;
  await new Promise((r) => setTimeout(r, 400));
  results.push(['rooms are isolated', !leaked, leaked ? 'LEAKED' : 'no cross-room traffic']);
  a.close(); b.close(); other.close();
}

console.log('');
let failed = 0;
for (const [name, ok, detail] of results) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name.padEnd(52)} ${detail}`);
  if (!ok) failed++;
}
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
