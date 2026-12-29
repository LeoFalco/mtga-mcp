import { expect, test } from "bun:test";
import { create, toBinary } from "@bufbuild/protobuf";
import { getFormats, maxCopies } from "../../src/arena/formats";
import { CmdType } from "../../src/gen/envelope_pb";
import { FormatConfigSchema, GetFormatsResponseSchema } from "../../src/gen/formats_pb";
import { ProtobufPayload } from "../../src/protocol/envelope";

test("getFormats decodes the protobuf reply", async () => {
  const bytes = toBinary(
    GetFormatsResponseSchema,
    create(GetFormatsResponseSchema, {
      formats: [{ name: "Historic", legalSets: ["M19"], bannedTitleIds: [7] }],
    }),
  );
  const calls: unknown[] = [];
  const formats = await getFormats({
    request: async (type) => {
      calls.push(type);
      return new ProtobufPayload("type.googleapis.com/x", bytes);
    },
  });
  expect(calls).toEqual([CmdType.GET_FORMATS]);
  expect(formats.map((f) => [f.name, f.legalSets, f.bannedTitleIds])).toEqual([
    ["Historic", ["M19"], [7]],
  ]);
});

test("getFormats rejects a reply that is not protobuf", async () => {
  await expect(getFormats({ request: async () => ({}) })).rejects.toThrow(
    "Unexpected format list response",
  );
});

test("maxCopies follows the card count rule", () => {
  const rule = (cardCountRestriction: number) =>
    maxCopies(create(FormatConfigSchema, { cardCountRestriction }));
  expect([rule(0), rule(1), rule(2)]).toEqual([4, 1, 250]);
});
