/**
 * Wire constants.
 *
 * Everything here is either measured or explicitly marked as a hypothesis.
 * See ../../docs/16-EMPIRICAL-PROBE.md for how the discriminants were probed.
 */

/**
 * Index of the union-type field inside the root `SignalingMessage` table.
 *
 * HYPOTHESIS. FlatBuffers assigns slot indices in field-declaration order; the
 * reconstructed schema declares `msg_id` first and `payload` second, so the
 * union discriminant (which lives next to its union) sits at index 1. A capture
 * from the real client settles this in one shot.
 */
export const ROOT_TYPE_FIELD_INDEX = 1;

/**
 * Union discriminants, from the declaration order recovered out of the macOS
 * Host binary's name pool (data/signaling-enum-order.json).
 *
 * NONE = 0 is reserved by FlatBuffers for unions, so the first member is 1.
 *
 * PROVEN: the values are in the right neighbourhood — probing the live relay
 * with 1, 24, 25 and 45 produced four different behaviours.
 * NOT PROVEN: which value maps to which name.
 */
export const MessageType = {
  NONE: 0,
  PingMessage: 1,
  PongMessage: 2,
  ErrorMessage: 3,
  CreateRoomMessage: 4,
  RoomCreatedMessage: 5,
  JoinRoomMessage: 6,
  RoomJoinedMessage: 7,
  PeerJoinedMessage: 8,
  LeaveRoomMessage: 9,
  PeerLeftMessage: 10,
  OfferMessage: 11,
  AnswerMessage: 12,
  IceCandidateMessage: 13,
  HeartbeatMessage: 14,
  PresenceSubscribeMessage: 15,
  PresenceUnsubscribeMessage: 16,
  PresenceBatchMessage: 17,
  PresenceUpdateMessage: 18,
  PairValidateMessage: 19,
  PairConfirmMessage: 20,
  TurnCredentialsRequestMessage: 21,
  TurnCredentialsResponseMessage: 22,
  ConnectionRejectedMessage: 23,
  HelloMessage: 24,
  WelcomeMessage: 25,
  AckMessage: 26,
  StatusMessage: 27,
  ActiveChangedMessage: 28,
  PeerSocketLostMessage: 29,
  TokenRefreshMessage: 30,
  LeaseRenewMessage: 31,
  PairRevokeMessage: 32,
  DeviceKeyRotateMessage: 33,
  IceRestartRequestMessage: 34,
  SessionReportMessage: 35,
  PowerCommandMessage: 36,
  PowerResultMessage: 37,
  WakeRelayMessage: 38,
  WakeRelayResultMessage: 39,
  PairWithdrawMessage: 40,
  PairWithdrawResultMessage: 41,
  HostHealthRelayMessage: 42,
  GuestInviteMessage: 43,
  GuestRedeemMessage: 44,
  GuestStatusMessage: 45,
} as const;

export type MessageTypeValue = (typeof MessageType)[keyof typeof MessageType];

/** Name lookup, for logs and error bodies. */
export function messageTypeName(value: number): string {
  for (const [name, v] of Object.entries(MessageType)) {
    if (v === value) return name;
  }
  return `unknown(${value})`;
}

/** Close codes. 4000-4999 is the application-private range. */
export const CloseCode = {
  Normal: 1000,
  GoingAway: 1001,
  ProtocolError: 1002,
  UnsupportedData: 1003,
  PolicyViolation: 1008,
  MessageTooBig: 1009,
  InternalError: 1011,
  /** Application: the relay refused because the frame was not a FlatBuffer. */
  MalformedFrame: 4400,
  /** Application: version gate — the peer's protocol is too old. */
  VersionBlocked: 4401,
  /** Application: rate limited. */
  RateLimited: 4429,
  /** Application: room is full. */
  RoomFull: 4409,
} as const;
