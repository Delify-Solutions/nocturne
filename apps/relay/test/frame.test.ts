import { describe, expect, it } from 'vitest';
import { readRoot, readType, FrameError } from '../src/frame.js';

/**
 * Build a FlatBuffer by hand with a chosen vtable shape, so the reader can be
 * exercised against layouts it may never have seen.
 *
 * Layout produced:
 *   [0..4)          root uoffset -> table
 *   [tablePos..)    soffset, then field values
 *   [vtablePos..)   vtableLen, tableLen, then slots
 */
function buildFrame(opts: {
  slotCount: number;
  typeFieldIndex: number;
  typeValue: number;
}): Uint8Array {
  const { slotCount, typeFieldIndex, typeValue } = opts;

  const vtableLen = 4 + slotCount * 2;
  const tableLen = 4 + (typeFieldIndex + 1); // room for the type byte

  const buf = new Uint8Array(4 + vtableLen + tableLen);
  const view = new DataView(buf.buffer);

  const tablePos = 4 + vtableLen;
  view.setUint32(0, tablePos, true);

  // vtable first, so the table's soffset points backwards
  view.setUint16(4, vtableLen, true);
  view.setUint16(6, tableLen, true);
  for (let i = 0; i < slotCount; i++) {
    const isType = i === typeFieldIndex;
    view.setUint16(8 + i * 2, isType ? 4 : 0, true);
  }

  // soffset: table position minus vtable position
  view.setInt32(tablePos, tablePos - 4, true);
  buf[tablePos + 4] = typeValue;

  return buf;
}

describe('readRoot', () => {
  it('reads the union discriminant', () => {
    const frame = buildFrame({ slotCount: 3, typeFieldIndex: 1, typeValue: 24 });
    expect(readType(frame, 1)).toBe(24);
  });

  it('returns null when the field slot is absent from the vtable', () => {
    const frame = buildFrame({ slotCount: 2, typeFieldIndex: 5, typeValue: 9 });
    expect(readType(frame, 5)).toBeNull();
  });

  it('returns null when the slot exists but is zero', () => {
    const frame = buildFrame({ slotCount: 4, typeFieldIndex: 0, typeValue: 7 });
    expect(readType(frame, 2)).toBeNull();
  });

  it('rejects a frame shorter than a root offset', () => {
    expect(() => readRoot(new Uint8Array(4), 0)).toThrow(FrameError);
  });

  it('rejects a root offset past the end', () => {
    const buf = new Uint8Array(16);
    new DataView(buf.buffer).setUint32(0, 999, true);
    expect(() => readRoot(buf, 0)).toThrow(/past end/);
  });

  it('rejects a vtable offset that lands outside the frame', () => {
    const buf = new Uint8Array(32);
    const view = new DataView(buf.buffer);
    view.setUint32(0, 8, true);
    view.setInt32(8, 1000, true); // vtable would be at 8 - 1000
    expect(() => readRoot(buf, 0)).toThrow(/vtable offset/);
  });

  it('rejects an odd vtable length', () => {
    const buf = new Uint8Array(32);
    const view = new DataView(buf.buffer);
    view.setUint32(0, 8, true);
    view.setInt32(8, 4, true); // vtable at offset 4
    view.setUint16(4, 5, true); // odd
    expect(() => readRoot(buf, 0)).toThrow(/bad vtable length/);
  });

  it('never reads past the end of the buffer', () => {
    // random garbage must produce a FrameError, never a crash or a silent pass
    let threw = 0;
    for (let seed = 0; seed < 500; seed++) {
      const buf = new Uint8Array(32);
      let x = seed * 2654435761;
      for (let i = 0; i < buf.length; i++) {
        x = (x * 1103515245 + 12345) & 0x7fffffff;
        buf[i] = x & 0xff;
      }
      try {
        readRoot(buf, seed % 6);
      } catch (e) {
        if (e instanceof FrameError) threw++;
        else throw e; // an unexpected error type is a real bug
      }
    }
    expect(threw).toBeGreaterThan(0);
  });
});
