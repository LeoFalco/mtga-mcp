import { create, fromBinary, toBinary } from "@bufbuild/protobuf";
import { CmdSchema, type CmdType, ResponseSchema } from "../../src/gen/envelope_pb";
import type { Transport, TransportFactory, TransportHandlers } from "../../src/protocol/connection";
import {
  encodeFrame,
  type Frame,
  FrameDecoder,
  MessageType,
  SerializationFormat,
} from "../../src/protocol/frame";

export interface ReceivedCommand {
  readonly type: CmdType;
  readonly transId: string;
  readonly payload: unknown;
}

/** In-memory stand-in for the Front Door server, driven by the test. */
export class FakeServer {
  readonly received: ReceivedCommand[] = [];
  readonly frames: Frame[] = [];
  closed = false;
  private handlers: TransportHandlers | undefined;
  private readonly decoder = new FrameDecoder();

  constructor(private readonly reply?: (command: ReceivedCommand) => unknown) {}

  readonly factory: TransportFactory = async (handlers) => {
    this.handlers = handlers;
    const transport: Transport = {
      write: (data) => this.onClientWrite(data),
      close: () => {
        this.closed = true;
      },
    };
    return transport;
  };

  send(bytes: Uint8Array): void {
    this.handlers?.onData(bytes);
  }

  respond(transId: string, payload: unknown): void {
    const value = new TextEncoder().encode(JSON.stringify(payload));
    const response = create(ResponseSchema, {
      rawTransId: transId,
      payload: { case: "jsonPayload", value },
    });
    this.send(
      encodeFrame(
        MessageType.Msg,
        SerializationFormat.Protobuf,
        toBinary(ResponseSchema, response),
      ),
    );
  }

  fail(transId: string, code: number, message: string): void {
    const response = create(ResponseSchema, { rawTransId: transId, error: { code, message } });
    this.send(
      encodeFrame(
        MessageType.Msg,
        SerializationFormat.Protobuf,
        toBinary(ResponseSchema, response),
      ),
    );
  }

  drop(error?: Error): void {
    this.handlers?.onClose(error);
  }

  private onClientWrite(data: Uint8Array): void {
    for (const frame of this.decoder.push(data)) {
      this.frames.push(frame);
      if (frame.type !== MessageType.Msg) continue;
      const cmd = fromBinary(CmdSchema, frame.body);
      const json =
        cmd.payload.case === "jsonPayload" ? new TextDecoder().decode(cmd.payload.value) : "";
      const command = {
        type: cmd.type,
        transId: cmd.rawTransId,
        payload: json ? JSON.parse(json) : undefined,
      };
      this.received.push(command);
      if (this.reply) {
        const answer = this.reply(command);
        queueMicrotask(() => this.respond(command.transId, answer));
      }
    }
  }
}
