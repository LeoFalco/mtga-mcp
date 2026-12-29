import { describe, expect, test } from "bun:test";
import { create, fromBinary, toBinary } from "@bufbuild/protobuf";
import { CmdSchema, CmdType, ResponseSchema } from "../../src/gen/envelope_pb";
import { decodeResponse, encodeCommand, ProtobufPayload } from "../../src/protocol/envelope";

const json = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));

describe("encodeCommand", () => {
  test("puts the request JSON and transaction id in a Cmd envelope", () => {
    const { transId, bytes } = encodeCommand(CmdType.DECK_GET_DECK_SUMMARIES_V3, { a: 1 }, "id-1");
    const cmd = fromBinary(CmdSchema, bytes);
    expect(transId).toBe("id-1");
    expect(cmd.type).toBe(CmdType.DECK_GET_DECK_SUMMARIES_V3);
    expect(cmd.rawTransId).toBe("id-1");
    expect(cmd.payload.case).toBe("jsonPayload");
    expect(new TextDecoder().decode(cmd.payload.value as Uint8Array)).toBe('{"a":1}');
  });

  test("sends an empty object when there is no payload", () => {
    const cmd = fromBinary(CmdSchema, encodeCommand(CmdType.AUTHENTICATE, undefined).bytes);
    expect(new TextDecoder().decode(cmd.payload.value as Uint8Array)).toBe("{}");
  });
});

describe("decodeResponse", () => {
  const encode = (init: Parameters<typeof create<typeof ResponseSchema>>[1]) =>
    toBinary(ResponseSchema, create(ResponseSchema, init));

  test("parses a JSON payload and normalizes the transaction id", () => {
    const bytes = encode({
      rawTransId: "ABC",
      payload: { case: "jsonPayload", value: json({ ok: true }) },
    });
    expect(decodeResponse(bytes)).toEqual({
      kind: "result",
      transId: "abc",
      payload: { ok: true },
    });
  });

  test("returns a plain text payload as it is, like the game's string replies", () => {
    const bytes = encode({
      rawTransId: "x",
      payload: { case: "jsonPayload", value: new TextEncoder().encode("Success") },
    });
    expect(decodeResponse(bytes)).toEqual({ kind: "result", transId: "x", payload: "Success" });
  });

  test("returns a protobuf payload with its type", () => {
    const bytes = encode({
      rawTransId: "x",
      payload: {
        case: "protobufPayload",
        value: { typeUrl: "type/x", value: new Uint8Array([8, 1]) },
      },
    });
    const decoded = decodeResponse(bytes);
    expect(decoded.kind === "result" && decoded.payload).toBeInstanceOf(ProtobufPayload);
  });

  test("gunzips compressed payloads", () => {
    const value = Bun.gzipSync(json([1, 2]));
    const bytes = encode({
      rawTransId: "x",
      compressed: true,
      payload: { case: "jsonPayload", value },
    });
    expect(decodeResponse(bytes)).toEqual({ kind: "result", transId: "x", payload: [1, 2] });
  });

  test("skips the length prefix before compressed payloads", () => {
    const raw = json([1, 2]);
    const gzip = Bun.gzipSync(raw);
    const value = new Uint8Array(4 + gzip.length);
    new DataView(value.buffer).setInt32(0, raw.length, true);
    value.set(gzip, 4);
    const bytes = encode({
      rawTransId: "x",
      compressed: true,
      payload: { case: "jsonPayload", value },
    });
    expect(decodeResponse(bytes)).toEqual({ kind: "result", transId: "x", payload: [1, 2] });
  });

  test("skips a length prefix that itself starts with the gzip magic", () => {
    const gzip = Bun.gzipSync(json([1, 2]));
    const value = new Uint8Array(4 + gzip.length);
    value.set([0x1f, 0x8b, 0, 0]);
    value.set(gzip, 4);
    const bytes = encode({
      rawTransId: "x",
      compressed: true,
      payload: { case: "jsonPayload", value },
    });
    expect(decodeResponse(bytes)).toEqual({ kind: "result", transId: "x", payload: [1, 2] });
  });

  test("reports server errors", () => {
    const bytes = encode({ rawTransId: "x", error: { code: 7, message: "nope" } });
    expect(decodeResponse(bytes)).toEqual({
      kind: "error",
      transId: "x",
      code: 7,
      message: "nope",
    });
  });

  test("returns undefined for an empty payload", () => {
    const bytes = encode({
      rawTransId: "x",
      payload: { case: "jsonPayload", value: new Uint8Array() },
    });
    expect(decodeResponse(bytes)).toEqual({ kind: "result", transId: "x", payload: undefined });
  });
});
