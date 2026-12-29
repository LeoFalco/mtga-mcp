import { create, fromBinary, toBinary } from "@bufbuild/protobuf";
import { CmdSchema, type CmdType, ResponseSchema } from "../gen/envelope_pb";

export interface EncodedCommand {
  readonly transId: string;
  readonly bytes: Uint8Array;
}

export type DecodedResponse =
  | { readonly kind: "result"; readonly transId: string; readonly payload: unknown }
  | {
      readonly kind: "error";
      readonly transId: string;
      readonly code: number;
      readonly message: string;
    };

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** Wraps a JSON request in a Cmd envelope, the way the client sends Front Door calls. */
export function encodeCommand(
  type: CmdType,
  payload: unknown,
  transId: string = crypto.randomUUID(),
): EncodedCommand {
  const json = encoder.encode(JSON.stringify(payload ?? {}));
  const cmd = create(CmdSchema, {
    type,
    rawTransId: transId,
    payload: { case: "jsonPayload", value: json },
  });
  return { transId, bytes: toBinary(CmdSchema, cmd) };
}

export function decodeResponse(bytes: Uint8Array): DecodedResponse {
  const response = fromBinary(ResponseSchema, bytes);
  const transId = response.rawTransId.toLowerCase();
  if (response.error) {
    return {
      kind: "error",
      transId,
      code: response.error.code,
      message: response.error.message,
    };
  }
  if (response.payload.case !== "jsonPayload") {
    return { kind: "result", transId, payload: undefined };
  }
  const raw = response.compressed
    ? Bun.gunzipSync(new Uint8Array(response.payload.value))
    : response.payload.value;
  const text = decoder.decode(raw);
  return { kind: "result", transId, payload: text.length === 0 ? undefined : JSON.parse(text) };
}
