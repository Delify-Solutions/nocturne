import { describe, expect, it } from 'vitest';
import * as flatbuffers from 'flatbuffers';
import { HelloMessage } from '../src/remio/signaling/hello-message.js';
import { SignalingMessage } from '../src/remio/signaling/signaling-message.js';
import { MessagePayload } from '../src/remio/signaling/message-payload.js';

/**
 * The schema's own round-trip. If this fails, the .fbs no longer compiles to
 * something usable and every consumer breaks.
 */
describe('signaling schema', () => {
  it('round-trips a Hello', () => {
    const b = new flatbuffers.Builder(128);
    const dev = b.createString('probe-device');
    const app = b.createString('4.0.1');

    // flatc 25 emits start/add/end rather than a combined create helper
    HelloMessage.startHelloMessage(b);
    HelloMessage.addProtocolVersion(b, 4);
    HelloMessage.addDeviceId(b, dev);
    HelloMessage.addAppVersion(b, app);
    const hello = HelloMessage.endHelloMessage(b);

    const msgId = b.createString('m-1');

    SignalingMessage.startSignalingMessage(b);
    SignalingMessage.addMsgId(b, msgId);
    SignalingMessage.addPayloadType(b, MessagePayload.HelloMessage);
    SignalingMessage.addPayload(b, hello);
    b.finish(SignalingMessage.endSignalingMessage(b));

    const bytes = b.asUint8Array();
    expect(bytes.length).toBeGreaterThan(0);

    const decoded = SignalingMessage.getRootAsSignalingMessage(
      new flatbuffers.ByteBuffer(bytes),
    );
    expect(decoded.msgId()).toBe('m-1');
    expect(decoded.payloadType()).toBe(MessagePayload.HelloMessage);

    const out = new HelloMessage();
    decoded.payload(out);
    expect(out.deviceId()).toBe('probe-device');
    expect(out.protocolVersion()).toBe(4);
    expect(out.appVersion()).toBe('4.0.1');
  });

  it('declares Hello at discriminant 24', () => {
    expect(MessagePayload.HelloMessage).toBe(24);
  });
});
