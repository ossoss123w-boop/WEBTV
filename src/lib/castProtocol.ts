export const CODE_LENGTH = 6;
export const TARGET_VIDEO_BITRATE = 12_000_000;
export const TARGET_MAX_FRAMERATE = 60;

export type SignalPayload =
  | { kind: 'offer'; sdp: RTCSessionDescriptionInit }
  | { kind: 'answer'; sdp: RTCSessionDescriptionInit }
  | { kind: 'ice-candidate'; candidate: RTCIceCandidateInit };

export type ClientMessage =
  | { type: 'register-tv' }
  | { type: 'check-code'; code: string }
  | { type: 'join-room'; code: string }
  | { type: 'leave-room'; code: string }
  | { type: 'signal'; code: string; payload: SignalPayload }
  | { type: 'ping' };

export type ServerErrorReason = 'invalid-code' | 'room-busy' | 'bad-request';

export type ServerMessage =
  | { type: 'tv-registered'; code: string }
  | { type: 'code-status'; code: string; valid: boolean }
  | { type: 'joined-room'; code: string }
  | { type: 'sender-joined' }
  | { type: 'sender-left' }
  | { type: 'tv-disconnected' }
  | { type: 'signal'; code: string; payload: SignalPayload }
  | { type: 'error'; reason: ServerErrorReason; message: string }
  | { type: 'pong' };

export interface CodecLike {
  mimeType: string;
  sdpFmtpLine?: string;
}

export const DISPLAY_MEDIA_CONSTRAINTS: DisplayMediaStreamOptions = {
  video: {
    width: { ideal: 1920, max: 1920 },
    height: { ideal: 1080, max: 1080 },
    frameRate: { ideal: 60, max: 60 },
    displaySurface: 'monitor',
  },
  audio: true,
};

export function normalizeRoomCode(raw: string): string {
  return raw.replace(/\D/g, '').slice(0, CODE_LENGTH);
}

export function isValidRoomCode(code: string): boolean {
  return /^\d{6}$/.test(code);
}

export function generateUniqueCode(
  existingCodes: ReadonlySet<string>,
  randomInt: (min: number, max: number) => number = (min, max) =>
    Math.floor(Math.random() * (max - min + 1)) + min
): string {
  for (let attempt = 0; attempt < 200; attempt++) {
    const candidate = String(randomInt(100000, 999999));
    if (!existingCodes.has(candidate)) {
      return candidate;
    }
  }
  for (let n = 100000; n <= 999999; n++) {
    const candidate = String(n);
    if (!existingCodes.has(candidate)) {
      return candidate;
    }
  }
  throw new Error('No room codes available');
}

export function selectPreferredVideoCodecs<T extends CodecLike>(
  codecs: readonly T[]
): T[] {
  const priorityMimeOrder = ['video/h264', 'video/vp9', 'video/vp8'];
  const getRank = (mimeType: string): number => {
    const normalized = mimeType.toLowerCase();
    const idx = priorityMimeOrder.indexOf(normalized);
    if (idx !== -1) return idx;
    if (
      normalized === 'video/rtx' ||
      normalized === 'video/red' ||
      normalized === 'video/ulpfec'
    ) {
      return priorityMimeOrder.length + 1;
    }
    return priorityMimeOrder.length;
  };

  return [...codecs].sort((a, b) => getRank(a.mimeType) - getRank(b.mimeType));
}

export function buildSenderParameters(
  current: RTCRtpSendParameters
): RTCRtpSendParameters {
  const encodings =
    current.encodings && current.encodings.length > 0
      ? current.encodings.map((enc, index) =>
          index === 0
            ? {
                ...enc,
                maxBitrate: TARGET_VIDEO_BITRATE,
                maxFramerate: TARGET_MAX_FRAMERATE,
                scaleResolutionDownBy: 1,
              }
            : enc
        )
      : [
          {
            maxBitrate: TARGET_VIDEO_BITRATE,
            maxFramerate: TARGET_MAX_FRAMERATE,
            scaleResolutionDownBy: 1,
          },
        ];

  return {
    ...current,
    degradationPreference: 'maintain-framerate',
    encodings,
  };
}

export function parseClientMessage(raw: string): ClientMessage | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object') {
    return null;
  }
  const msg = parsed as Record<string, unknown>;
  switch (msg.type) {
    case 'register-tv':
    case 'ping':
      return { type: msg.type };
    case 'check-code':
    case 'join-room':
    case 'leave-room': {
      if (typeof msg.code !== 'string') return null;
      return { type: msg.type, code: normalizeRoomCode(msg.code) };
    }
    case 'signal': {
      if (typeof msg.code !== 'string' || !msg.payload || typeof msg.payload !== 'object') {
        return null;
      }
      const payload = msg.payload as Record<string, unknown>;
      if (
        (payload.kind === 'offer' || payload.kind === 'answer') &&
        payload.sdp &&
        typeof payload.sdp === 'object'
      ) {
        return {
          type: 'signal',
          code: normalizeRoomCode(msg.code),
          payload: {
            kind: payload.kind,
            sdp: payload.sdp as RTCSessionDescriptionInit,
          },
        };
      }
      if (
        payload.kind === 'ice-candidate' &&
        payload.candidate &&
        typeof payload.candidate === 'object'
      ) {
        return {
          type: 'signal',
          code: normalizeRoomCode(msg.code),
          payload: {
            kind: 'ice-candidate',
            candidate: payload.candidate as RTCIceCandidateInit,
          },
        };
      }
      return null;
    }
    default:
      return null;
  }
}
