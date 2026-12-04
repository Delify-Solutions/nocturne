/**
 * Minimal FlatBuffers reader for the relay.
 *
 * The relay does what the real one does: verify that a frame is structurally
 * sound, read exactly one routing field, and forward the bytes untouched. It
 * never decodes a payload, so it needs no schema — just enough of the format to
 * find the root table's union type and reject garbage.
 *
 * Format reminder:
 *   [0..4)   uoffset  -> root table offset, relative to itself
 *   table    soffset  -> vtable offset, *subtracted* from the table position
 *   vtable   u16 vtable_len, u16 table_len, then (vtable_len-4)/2 u16 slots
 */

export const FLATBUFFER_MAX_FRAME = 1 << 20; // 1 MiB, generous for SDP + ICE

export class FrameError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'FrameError';
  }
}

/** Read a little-endian u16/u32/i32 without allocating. */
function u16(buf: Uint8Array, at: number): number {
  if (at + 2 > buf.length) throw new FrameError('truncated u16');
  return buf[at]! | (buf[at + 1]! << 8);
}

function u32(buf: Uint8Array, at: number): number {
  if (at + 4 > buf.length) throw new FrameError('truncated u32');
  return (
    (buf[at]! | (buf[at + 1]! << 8) | (buf[at + 2]! << 16) | (buf[at + 3]! << 24)) >>> 0
  );
}

function i32(buf: Uint8Array, at: number): number {
  if (at + 4 > buf.length) throw new FrameError('truncated i32');
  return buf[at]! | (buf[at + 1]! << 8) | (buf[at + 2]! << 16) | (buf[at + 3]! << 24);
}

export interface RootInfo {
  /** Byte at the union discriminant slot, or null when the field is absent. */
  type: number | null;
  /** Offset of the root table within the buffer. */
  tablePos: number;
  /** Field offset of the union type slot inside the table, or 0 when absent. */
  typeFieldOffset: number;
}

/**
 * Locate the root table and its union-type slot.
 *
 * The field *index* is a parameter because the reconstructed schema's field
 * order is still a hypothesis. Callers pass the index they built against;
 * `relay.ts` reads it from configuration so a wrong guess is a config change,
 * not a code change.
 */
export function readRoot(buf: Uint8Array, typeFieldIndex: number): RootInfo {
  if (buf.length < 8) throw new FrameError('frame shorter than a root offset');

  const tablePos = u32(buf, 0);
  if (tablePos + 4 > buf.length) throw new FrameError('root offset past end of frame');

  const soffset = i32(buf, tablePos);
  const vtablePos = tablePos - soffset;
  if (vtablePos < 0 || vtablePos + 4 > buf.length) {
    throw new FrameError('vtable offset outside frame');
  }

  const vtableLen = u16(buf, vtablePos);
  if (vtableLen < 4 || (vtableLen & 1) !== 0) throw new FrameError('bad vtable length');

  const slotCount = (vtableLen - 4) / 2;
  if (typeFieldIndex >= slotCount) {
    return { type: null, tablePos, typeFieldOffset: 0 };
  }

  const slotPos = vtablePos + 4 + typeFieldIndex * 2;
  if (slotPos + 2 > buf.length) throw new FrameError('vtable slot past end');

  const fieldOffset = u16(buf, slotPos);
  if (fieldOffset === 0) return { type: null, tablePos, typeFieldOffset: 0 };

  const typeAt = tablePos + fieldOffset;
  if (typeAt >= buf.length) throw new FrameError('type field past end of frame');

  return { type: buf[typeAt]!, tablePos, typeFieldOffset: fieldOffset };
}

/** Convenience: the union discriminant, or null when the frame carries none. */
export function readType(buf: Uint8Array, typeFieldIndex: number): number | null {
  return readRoot(buf, typeFieldIndex).type;
}
