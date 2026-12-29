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

/** A reply that could not be decoded; `transId` is set when the envelope itself was readable. */
export class ResponseDecodeError extends Error {
  override readonly name = "ResponseDecodeError";

  constructor(
    message: string,
    readonly transId: string | undefined,
  ) {
    super(message);
  }
}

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

/** Compressed payloads are gzip, usually after a 4 byte little-endian uncompressed length. */
function inflate(bytes: Uint8Array): Uint8Array {
  const isGzip = (at: number) => bytes[at] === 0x1f && bytes[at + 1] === 0x8b;
  // The length prefix itself can start with the gzip magic, so try offset 4 first.
  if (isGzip(4)) {
    try {
      return Bun.gunzipSync(new Uint8Array(bytes.subarray(4)));
    } catch (error) {
      if (!isGzip(0)) throw error;
    }
  }
  return Bun.gunzipSync(new Uint8Array(bytes));
}

/** A reply whose payload is a protobuf message (google.protobuf.Any), already decompressed. */
export class ProtobufPayload {
  constructor(
    readonly typeUrl: string,
    readonly bytes: Uint8Array,
  ) {}
}

export function decodeResponse(bytes: Uint8Array): DecodedResponse {
  let response: ReturnType<typeof fromBinary<typeof ResponseSchema>>;
  try {
    response = fromBinary(ResponseSchema, bytes);
  } catch (error) {
    throw new ResponseDecodeError(messageOf(error), undefined);
  }
  const transId = response.rawTransId.toLowerCase();
  if (response.error) {
    return {
      kind: "error",
      transId,
      code: response.error.code,
      message: response.error.message,
    };
  }
  if (response.payload.case === "protobufPayload") {
    try {
      const any = response.payload.value;
      const bytes = response.compressed ? inflate(any.value) : any.value;
      return { kind: "result", transId, payload: new ProtobufPayload(any.typeUrl, bytes) };
    } catch (error) {
      throw new ResponseDecodeError(messageOf(error), transId);
    }
  }
  if (response.payload.case !== "jsonPayload") {
    return { kind: "result", transId, payload: undefined };
  }
  let text: string;
  try {
    const raw = response.compressed ? inflate(response.payload.value) : response.payload.value;
    text = decoder.decode(raw);
  } catch (error) {
    throw new ResponseDecodeError(messageOf(error), transId);
  }
  if (text.length === 0) return { kind: "result", transId, payload: undefined };
  try {
    return { kind: "result", transId, payload: JSON.parse(text) };
  } catch {
    // Some replies are plain text, such as "Success" from Deck_DeleteDeck; the game reads
    // those with StringUtils.DeserializeString.
    return { kind: "result", transId, payload: text };
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
