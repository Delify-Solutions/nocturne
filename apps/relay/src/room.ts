/**
 * A room is one signaling exchange between peers, hosted by a Durable Object.
 *
 * Why a Durable Object and not the Worker's global state: a Worker instance is
 * ephemeral and not unique per room, so two peers connecting a second apart can
 * land on different isolates. A Durable Object is addressable by name and is
 * the only copy, which is exactly the guarantee a room needs.
 *
 * The object stores no message history. It forwards frames and keeps a roster.
 */

import { CloseCode, MessageType } from './protocol.js';
import { readType, FrameError } from './frame.js';
import { ROOT_TYPE_FIELD_INDEX } from './protocol.js';

export interface Peer {
  peerId: string;
  deviceId: string;
  role: 'host' | 'client' | 'guest';
  /** Increments on every new socket for this peer — the real relay calls this socketGen. */
  socketGen: number;
  joinedAtMs: number;
  lastSeenMs: number;
}

export interface RoomState {
  roomId: string;
  createdAtMs: number;
  peers: Map<string, Peer>;
  /** WebSocket by peerId. A peer has at most one live socket. */
  sockets: Map<string, WebSocket>;
}

/** Attachments carried on the WebSocket itself, so no lookup is needed. */
export interface SocketAttachment {
  peerId: string;
  deviceId: string;
  role: Peer['role'];
  socketGen: number;
}

const MAX_PEERS_PER_ROOM = 8;

export class Room implements DurableObject {
  private readonly state: DurableObjectState;
  private room: RoomState;
  private messageBucket = { tokens: 150, lastRefillMs: 0 };

  constructor(state: DurableObjectState, _env: unknown) {
    this.state = state;
    this.room = {
      roomId: '',
      createdAtMs: Date.now(),
      peers: new Map(),
      sockets: new Map(),
    };
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);

    if (request.headers.get('Upgrade') !== 'websocket') {
      return new Response('expected websocket', { status: 426 });
    }

    const roomId = url.searchParams.get('room') ?? '';
    const peerId = url.searchParams.get('peer') ?? '';
    const deviceId = url.searchParams.get('device') ?? '';
    const roleParam = url.searchParams.get('role');
    const role: Peer['role'] =
      roleParam === 'host' || roleParam === 'guest' ? roleParam : 'client';

    if (!roomId || !peerId || !deviceId) {
      return new Response('room, peer and device are required', { status: 400 });
    }

    if (this.room.peers.size >= MAX_PEERS_PER_ROOM && !this.room.peers.has(peerId)) {
      return new Response('room full', { status: 409 });
    }

    this.room.roomId = roomId;

    const pair = new WebSocketPair();
    const [clientSide, serverSide] = [pair[0], pair[1]];

    const previous = this.room.peers.get(peerId);
    const socketGen = (previous?.socketGen ?? 0) + 1;

    const attachment: SocketAttachment = { peerId, deviceId, role, socketGen };
    serverSide.serializeAttachment(attachment);

    this.room.peers.set(peerId, {
      peerId,
      deviceId,
      role,
      socketGen,
      joinedAtMs: previous?.joinedAtMs ?? Date.now(),
      lastSeenMs: Date.now(),
    });
    this.room.sockets.set(peerId, serverSide);

    // A resuming peer keeps its slot; the stale socket is closed so the peer
    // does not receive duplicates.
    if (previous) {
      const old = this.room.sockets.get(peerId);
      if (old && old !== serverSide) {
        try {
          old.close(CloseCode.GoingAway, 'replaced by a newer socket');
        } catch {
          /* already gone */
        }
      }
    }

    serverSide.accept();

    serverSide.addEventListener('message', (event) => {
      this.onMessage(serverSide, event.data);
    });

    serverSide.addEventListener('close', () => {
      this.onClose(serverSide);
    });

    serverSide.addEventListener('error', () => {
      this.onClose(serverSide);
    });

    return new Response(null, { status: 101, webSocket: clientSide });
  }

  private onMessage(sender: WebSocket, data: string | ArrayBuffer): void {
    const now = Date.now();
    if (!this.takeMessageToken(now)) {
      sender.close(CloseCode.RateLimited, 'message rate exceeded');
      return;
    }

    const attachment = sender.deserializeAttachment() as SocketAttachment | null;
    if (!attachment) {
      sender.close(CloseCode.InternalError, 'socket has no attachment');
      return;
    }

    if (!(data instanceof ArrayBuffer)) {
      // Text frames are not part of this protocol. Refusing them with a specific
      // close code is what makes the failure diagnosable from the client side.
      sender.close(CloseCode.UnsupportedData, 'signaling frames are binary FlatBuffers');
      return;
    }

    const frame = new Uint8Array(data);

    let type: number | null;
    try {
      type = readType(frame, ROOT_TYPE_FIELD_INDEX);
    } catch (error) {
      const detail = error instanceof FrameError ? error.message : 'unreadable frame';
      sender.close(CloseCode.MalformedFrame, `malformed FlatBuffers: ${detail}`);
      return;
    }

    // A frame with no type, or with the union's NONE default, cannot be routed
    // or interpreted. Refusing it here keeps the failure at the edge instead of
    // handing the peer a message it has no handler for.
    if (type === null || type === MessageType.NONE) {
      sender.close(CloseCode.MalformedFrame, 'frame carries no message type');
      return;
    }

    const peer = this.room.peers.get(attachment.peerId);
    if (peer) peer.lastSeenMs = now;

    switch (type) {
      case MessageType.LeaveRoomMessage:
        this.broadcast(attachment.peerId, frame);
        this.dropPeer(attachment.peerId, CloseCode.Normal, 'left');
        return;

      case MessageType.HeartbeatMessage:
        // Heartbeats are answered locally, never forwarded — they exist to keep
        // the socket alive, not to inform the other peer.
        return;

      default:
        this.broadcast(attachment.peerId, frame);
    }
  }

  private onClose(sender: WebSocket): void {
    const attachment = sender.deserializeAttachment() as SocketAttachment | null;
    if (!attachment) return;

    const peer = this.room.peers.get(attachment.peerId);
    // Only remove the peer if the closing socket is the current one. A stale
    // socket closing after a resume must not evict the live peer.
    if (peer && peer.socketGen === attachment.socketGen) {
      this.room.peers.delete(attachment.peerId);
      this.room.sockets.delete(attachment.peerId);
    }
  }

  private dropPeer(peerId: string, code: number, reason: string): void {
    const socket = this.room.sockets.get(peerId);
    this.room.peers.delete(peerId);
    this.room.sockets.delete(peerId);
    if (socket) {
      try {
        socket.close(code, reason);
      } catch {
        /* already closed */
      }
    }
  }

  private broadcast(fromPeerId: string, frame: Uint8Array): void {
    for (const [peerId, socket] of this.room.sockets) {
      if (peerId === fromPeerId) continue;
      try {
        socket.send(frame);
      } catch {
        // A failed send means the socket is dead; drop the peer rather than
        // retry. The client will reconnect and resume.
        this.dropPeer(peerId, CloseCode.GoingAway, 'send failed');
      }
    }
  }

  private takeMessageToken(nowMs: number): boolean {
    if (this.messageBucket.lastRefillMs === 0) {
      this.messageBucket = { tokens: 150, lastRefillMs: nowMs };
    }
    const elapsedSec = Math.max(0, (nowMs - this.messageBucket.lastRefillMs) / 1000);
    this.messageBucket.tokens = Math.min(150, this.messageBucket.tokens + elapsedSec * 100);
    this.messageBucket.lastRefillMs = nowMs;
    if (this.messageBucket.tokens < 1) return false;
    this.messageBucket.tokens -= 1;
    return true;
  }

  /** Roster snapshot, for diagnostics. */
  async roster(): Promise<Array<Omit<Peer, never>>> {
    return [...this.room.peers.values()];
  }
}
