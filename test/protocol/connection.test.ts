import { describe, expect, test } from "bun:test";
import { create, toBinary } from "@bufbuild/protobuf";
import { CmdType, ResponseSchema } from "../../src/gen/envelope_pb";
import { FrontDoorClient, FrontDoorError } from "../../src/protocol/connection";
import { encodeFrame, MessageType, SerializationFormat } from "../../src/protocol/frame";
import { FakeServer } from "../support/fake-server";

describe("FrontDoorClient", () => {
  test("resolves a request with the response that carries its transaction id", async () => {
    const server = new FakeServer(() => ({ hello: "world" }));
    const client = await FrontDoorClient.connect(server.factory);
    expect(await client.request(CmdType.DECK_GET_DECK_SUMMARIES_V3, { x: 1 })).toEqual({
      hello: "world",
    });
    expect(server.received[0]?.payload).toEqual({ x: 1 });
  });

  test("rejects with the server error", async () => {
    const server = new FakeServer();
    const client = await FrontDoorClient.connect(server.factory);
    const pending = client.request(CmdType.AUTHENTICATE, {});
    const sent = server.received[0];
    if (!sent) throw new Error("nothing was sent");
    server.fail(sent.transId, 1009, "denied");
    await expect(pending).rejects.toMatchObject({
      name: "FrontDoorError",
      code: 1009,
      message: "denied",
    });
  });

  test("answers pings with a pong carrying the same ticks and format", async () => {
    const server = new FakeServer();
    await FrontDoorClient.connect(server.factory);
    const ticks = new Uint8Array([1, 2, 3, 4]);
    server.send(encodeFrame(MessageType.Ping, SerializationFormat.Protobuf, ticks));
    expect(server.frames[0]).toMatchObject({
      type: MessageType.Pong,
      format: SerializationFormat.Protobuf,
      body: ticks,
    });
  });

  test("times out requests without an answer", async () => {
    const server = new FakeServer();
    const client = await FrontDoorClient.connect(server.factory, { requestTimeoutMs: 5 });
    await expect(client.request(CmdType.AUTHENTICATE, {})).rejects.toThrow("Request timed out");
  });

  test("rejects pending requests when the connection drops", async () => {
    const server = new FakeServer();
    const client = await FrontDoorClient.connect(server.factory);
    const pending = client.request(CmdType.AUTHENTICATE, {});
    server.drop(new Error("reset"));
    await expect(pending).rejects.toThrow("Connection lost: reset");
    await expect(client.request(CmdType.AUTHENTICATE, {})).rejects.toBeInstanceOf(FrontDoorError);
  });

  test("ignores push notifications and undecodable replies", async () => {
    const server = new FakeServer();
    const client = await FrontDoorClient.connect(server.factory);
    let settled = false;
    const pending = client.request(CmdType.AUTHENTICATE, {}).finally(() => {
      settled = true;
    });
    server.respond("unknown", { push: true });
    server.send(encodeFrame(MessageType.Msg, SerializationFormat.Protobuf, new Uint8Array([0xff])));
    server.send(encodeFrame(MessageType.Msg, SerializationFormat.Json, new Uint8Array([0x7b])));
    await Bun.sleep(0);
    expect(settled).toBe(false);
    const sent = server.received[0];
    if (!sent) throw new Error("nothing was sent");
    server.respond(sent.transId, { ok: true });
    expect(await pending).toEqual({ ok: true });
  });

  test("reads a reply framed with the JSON format bits as a Response, as the game does", async () => {
    const server = new FakeServer();
    const client = await FrontDoorClient.connect(server.factory);
    const pending = client.request(CmdType.AUTHENTICATE, {});
    const sent = server.received[0];
    if (!sent) throw new Error("nothing was sent");
    const reply = create(ResponseSchema, {
      rawTransId: sent.transId,
      payload: { case: "jsonPayload", value: new TextEncoder().encode('{"ok":1}') },
    });
    server.send(
      encodeFrame(MessageType.Msg, SerializationFormat.Json, toBinary(ResponseSchema, reply)),
    );
    expect(await pending).toEqual({ ok: 1 });
  });

  test("rejects at once a reply for its request that cannot be decoded", async () => {
    const server = new FakeServer();
    const client = await FrontDoorClient.connect(server.factory);
    const pending = client.request(CmdType.AUTHENTICATE, {});
    const sent = server.received[0];
    if (!sent) throw new Error("nothing was sent");
    const reply = create(ResponseSchema, {
      rawTransId: sent.transId,
      compressed: true,
      payload: { case: "jsonPayload", value: new Uint8Array([1, 2, 3]) },
    });
    server.send(
      encodeFrame(MessageType.Msg, SerializationFormat.Protobuf, toBinary(ResponseSchema, reply)),
    );
    await expect(pending).rejects.toThrow("Could not decode the reply");
  });

  test("fails fast when the server closes before the client is ready", async () => {
    const client = await FrontDoorClient.connect(async (handlers) => {
      handlers.onClose();
      return { write: () => {}, close: () => {} };
    });
    await expect(client.request(CmdType.AUTHENTICATE, {})).rejects.toThrow("Connection is closed");
  });

  test("times out a connection that never opens and closes it if it opens late", async () => {
    let lateClose = false;
    let open: (t: { write(): void; close(): void }) => void = () => {};
    const connecting = FrontDoorClient.connect(
      () =>
        new Promise((resolve) => {
          open = resolve;
        }),
      { connectTimeoutMs: 5 },
    );
    await expect(connecting).rejects.toThrow("Connection timed out");
    open({
      write: () => {},
      close: () => {
        lateClose = true;
      },
    });
    await Bun.sleep(0);
    expect(lateClose).toBe(true);
  });
});
