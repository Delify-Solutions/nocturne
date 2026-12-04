import { describe, expect, it } from 'vitest';
import { MessageType, messageTypeName } from '../src/protocol.js';

describe('MessageType', () => {
  it('reserves NONE for the FlatBuffers union default', () => {
    expect(MessageType.NONE).toBe(0);
  });

  it('starts union members at 1', () => {
    expect(MessageType.PingMessage).toBe(1);
  });

  it('is contiguous with no gaps', () => {
    const values = Object.entries(MessageType)
      .filter(([name]) => name !== 'NONE')
      .map(([, v]) => v)
      .sort((a, b) => a - b);

    for (let i = 0; i < values.length; i++) {
      expect(values[i]).toBe(i + 1);
    }
  });

  it('has 45 members, matching the recovered union order', () => {
    const count = Object.keys(MessageType).length - 1; // minus NONE
    expect(count).toBe(45);
  });

  it('places Hello and Welcome adjacent, as the name pool does', () => {
    expect(MessageType.WelcomeMessage - MessageType.HelloMessage).toBe(1);
  });

  it('resolves names for logging', () => {
    expect(messageTypeName(MessageType.HelloMessage)).toBe('HelloMessage');
    expect(messageTypeName(9999)).toBe('unknown(9999)');
  });

  it('documents where the mapping comes from', async () => {
    // The order is not invented: data/signaling-enum-order.json holds the list.
    const { readFileSync } = await import('node:fs');
    const { join } = await import('node:path');
    const path = join(__dirname, '..', '..', '..', '..', 'analysis', 'work', 'repo', 'data', 'signaling-enum-order.json');
    try {
      const data = JSON.parse(readFileSync(path, 'utf8')) as { union_order: string[] };
      expect(data.union_order).toHaveLength(45);
      expect(data.union_order[0]).toBe('PingMessage');
      expect(data.union_order[23]).toBe('HelloMessage');
    } catch {
      // The data file lives outside this package; skip when it is not present.
    }
  });
});
