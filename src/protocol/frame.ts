/**
 * Wire framing used by the MTG Arena Front Door TCP connection.
 *
 * Header (little-endian), as read by the client's BufferMessageReader:
 * - 1 byte version (1, 3 or 4)
 * - 1 byte type, only for version >= 3: low nibble is the message type,
 *   high nibble is the serialization format (version 4 only)
 * - 4 bytes body length (int32)
 */

export const MessageType = { Msg: 1, Ping: 2, Pong: 3 } as const;
export type MessageType = (typeof MessageType)[keyof typeof MessageType];

export const SerializationFormat = { Json: 1, Protobuf: 2 } as const;
export type SerializationFormat = (typeof SerializationFormat)[keyof typeof SerializationFormat];

export type FrameVersion = 1 | 3 | 4;

export interface Frame {
  readonly version: FrameVersion;
  readonly type: MessageType;
  /** Present only on version 4 frames. */
  readonly format: SerializationFormat | undefined;
  readonly body: Uint8Array;
}

export class FrameError extends Error {
  override readonly name = "FrameError";
}

const LENGTH_SIZE = 4;
const DEFAULT_MAX_BODY_SIZE = 16 * 1024 * 1024;

const isMessageType = (value: number): value is MessageType => value >= 1 && value <= 3;
const isFormat = (value: number): value is SerializationFormat => value === 1 || value === 2;

/** Encodes a version 4 frame, the version the current client sends. */
export function encodeFrame(
  type: MessageType,
  format: SerializationFormat,
  body: Uint8Array,
): Uint8Array {
  const out = new Uint8Array(2 + LENGTH_SIZE + body.length);
  out[0] = 4;
  out[1] = (type & 0x0f) | ((format & 0x0f) << 4);
  new DataView(out.buffer).setInt32(2, body.length, true);
  out.set(body, 2 + LENGTH_SIZE);
  return out;
}

/** Incremental decoder: feed raw socket chunks, get back every complete frame. */
export class FrameDecoder {
  private buffer: Uint8Array = new Uint8Array(0);

  constructor(private readonly maxBodySize: number = DEFAULT_MAX_BODY_SIZE) {}

  push(chunk: Uint8Array): Frame[] {
    this.buffer = concat(this.buffer, chunk);
    const frames: Frame[] = [];
    for (;;) {
      const frame = this.tryReadFrame();
      if (!frame) return frames;
      frames.push(frame);
    }
  }

  private tryReadFrame(): Frame | undefined {
    const buf = this.buffer;
    const version = buf[0];
    if (version === undefined) return undefined;
    if (version !== 1 && version !== 3 && version !== 4) {
      throw new FrameError(`Unexpected header version ${version}`);
    }

    let offset = 1;
    let type: MessageType = MessageType.Msg;
    let format: SerializationFormat | undefined;

    if (version >= 3) {
      const typeByte = buf[offset];
      if (typeByte === undefined) return undefined;
      const rawType = typeByte & 0x0f;
      if (!isMessageType(rawType)) throw new FrameError(`Invalid message type ${rawType}`);
      type = rawType;
      if (version === 4) {
        const rawFormat = (typeByte >> 4) & 0x0f;
        if (!isFormat(rawFormat)) throw new FrameError(`Invalid serialization format ${rawFormat}`);
        format = rawFormat;
      }
      offset += 1;
    }

    if (buf.length < offset + LENGTH_SIZE) return undefined;
    const bodyLength = new DataView(buf.buffer, buf.byteOffset).getInt32(offset, true);
    if (bodyLength < 0 || bodyLength > this.maxBodySize) {
      throw new FrameError(`Invalid body length ${bodyLength}`);
    }
    offset += LENGTH_SIZE;

    if (buf.length < offset + bodyLength) return undefined;
    const body = buf.slice(offset, offset + bodyLength);
    this.buffer = buf.slice(offset + bodyLength);
    return { version, type, format, body };
  }
}

function concat(a: Uint8Array, b: Uint8Array): Uint8Array {
  if (a.length === 0) return b;
  const out = new Uint8Array(a.length + b.length);
  out.set(a);
  out.set(b, a.length);
  return out;
}
