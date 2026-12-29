import { describe, expect, test } from "bun:test";
import {
  encodeFrame,
  FrameDecoder,
  FrameError,
  MessageType,
  SerializationFormat,
} from "../../src/protocol/frame";

const bytes = (...values: number[]) => new Uint8Array(values);

describe("encodeFrame", () => {
  test("writes version 4, type and format nibbles and little-endian length", () => {
    const frame = encodeFrame(MessageType.Msg, SerializationFormat.Protobuf, bytes(0xaa, 0xbb));
    expect(frame).toEqual(bytes(4, 0x21, 2, 0, 0, 0, 0xaa, 0xbb));
  });
});

describe("FrameDecoder", () => {
  test("round-trips an encoded frame", () => {
    const body = new TextEncoder().encode("hello");
    const [frame] = new FrameDecoder().push(
      encodeFrame(MessageType.Msg, SerializationFormat.Json, body),
    );
    expect(frame).toEqual({
      version: 4,
      type: MessageType.Msg,
      format: SerializationFormat.Json,
      body,
    });
  });

  test("waits for the rest of a frame split across chunks", () => {
    const encoded = encodeFrame(MessageType.Ping, SerializationFormat.Protobuf, bytes(1, 2, 3, 4));
    const decoder = new FrameDecoder();
    for (const index of [0, 1, 2, 3, 4, 5, 6, 7, 8]) {
      expect(decoder.push(encoded.subarray(index, index + 1))).toEqual([]);
    }
    expect(decoder.push(encoded.subarray(9))).toHaveLength(1);
  });

  test("returns every frame contained in one chunk", () => {
    const a = encodeFrame(MessageType.Msg, SerializationFormat.Protobuf, bytes(1));
    const b = encodeFrame(MessageType.Pong, SerializationFormat.Protobuf, bytes(2, 3));
    const frames = new FrameDecoder().push(new Uint8Array([...a, ...b]));
    expect(frames.map((f) => f.type)).toEqual([MessageType.Msg, MessageType.Pong]);
  });

  test("reads version 1 frames, which carry no type byte", () => {
    const [frame] = new FrameDecoder().push(bytes(1, 1, 0, 0, 0, 0x7f));
    expect(frame).toEqual({
      version: 1,
      type: MessageType.Msg,
      format: undefined,
      body: bytes(0x7f),
    });
  });

  test("reads version 3 frames, which carry no format", () => {
    const [frame] = new FrameDecoder().push(bytes(3, 2, 0, 0, 0, 0));
    expect(frame?.type).toBe(MessageType.Ping);
    expect(frame?.format).toBeUndefined();
  });

  test.each([
    ["unknown version", bytes(2, 1, 0, 0, 0, 0)],
    ["invalid type", bytes(4, 0x29, 0, 0, 0, 0)],
    ["invalid format", bytes(4, 0x31, 0, 0, 0, 0)],
    ["negative length", bytes(4, 0x21, 0xff, 0xff, 0xff, 0xff)],
  ])("rejects %s", (_, input) => {
    expect(() => new FrameDecoder().push(input)).toThrow(FrameError);
  });

  test("rejects bodies above the configured limit", () => {
    expect(() => new FrameDecoder(1).push(bytes(4, 0x21, 2, 0, 0, 0))).toThrow(FrameError);
  });
});
