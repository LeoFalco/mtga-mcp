import { fromBinary } from "@bufbuild/protobuf";
import { CmdType } from "../gen/envelope_pb";
import { type FormatConfig, GetFormatsResponseSchema } from "../gen/formats_pb";
import { ProtobufPayload } from "../protocol/envelope";
import type { Requester } from "./decks";

export type { FormatConfig };

/** EFormatType in the client; only constructed formats have card legality. */
export const CONSTRUCTED = 3;

/** Every format the server knows, from `GetFormats`, which answers in protobuf. */
export async function getFormats(client: Requester): Promise<FormatConfig[]> {
  const response = await client.request(CmdType.GET_FORMATS, {});
  if (!(response instanceof ProtobufPayload)) {
    throw new Error("Unexpected format list response from the server");
  }
  return fromBinary(GetFormatsResponseSchema, response.bytes).formats;
}

/** Copies of one card a format allows, as the client's CardCountRule maps them. */
export function maxCopies(format: FormatConfig): number {
  if (format.cardCountRestriction === 1) return 1;
  if (format.cardCountRestriction === 2) return 250;
  return 4;
}
