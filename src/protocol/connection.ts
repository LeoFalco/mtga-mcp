import type { CmdType } from "../gen/envelope_pb";
import { decodeResponse, encodeCommand } from "./envelope";
import { encodeFrame, FrameDecoder, MessageType, SerializationFormat } from "./frame";

export interface TransportHandlers {
  onData(chunk: Uint8Array): void;
  onClose(error?: Error): void;
}

export interface Transport {
  write(data: Uint8Array): void;
  close(): void;
}

export type TransportFactory = (handlers: TransportHandlers) => Promise<Transport>;

export class FrontDoorError extends Error {
  override readonly name = "FrontDoorError";

  constructor(
    message: string,
    readonly code?: number,
  ) {
    super(message);
  }
}

interface Pending {
  resolve(payload: unknown): void;
  reject(error: Error): void;
  timer: ReturnType<typeof setTimeout>;
}

export interface ClientOptions {
  /** Same default the game client uses for Front Door calls. */
  readonly requestTimeoutMs?: number;
}

/** Request/response client over a Front Door connection. Push notifications are ignored. */
export class FrontDoorClient {
  private readonly frames = new FrameDecoder();
  private readonly pending = new Map<string, Pending>();
  private closed = false;

  private constructor(
    private readonly transport: Transport,
    private readonly requestTimeoutMs: number,
  ) {}

  static async connect(factory: TransportFactory, options: ClientOptions = {}) {
    let client: FrontDoorClient | undefined;
    const transport = await factory({
      onData: (chunk) => client?.handleData(chunk),
      onClose: (error) => client?.handleClose(error),
    });
    client = new FrontDoorClient(transport, options.requestTimeoutMs ?? 20_000);
    return client;
  }

  request(type: CmdType, payload: unknown): Promise<unknown> {
    if (this.closed) return Promise.reject(new FrontDoorError("Connection is closed"));
    const command = encodeCommand(type, payload);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(command.transId);
        reject(new FrontDoorError("Request timed out"));
      }, this.requestTimeoutMs);
      this.pending.set(command.transId, { resolve, reject, timer });
      this.transport.write(
        encodeFrame(MessageType.Msg, SerializationFormat.Protobuf, command.bytes),
      );
    });
  }

  close(): void {
    if (this.closed) return;
    this.transport.close();
    this.handleClose();
  }

  private handleData(chunk: Uint8Array): void {
    let frames: ReturnType<FrameDecoder["push"]>;
    try {
      frames = this.frames.push(chunk);
    } catch (error) {
      this.transport.close();
      this.handleClose(error instanceof Error ? error : new Error(String(error)));
      return;
    }
    for (const frame of frames) {
      if (frame.type === MessageType.Ping) {
        this.transport.write(encodeFrame(MessageType.Pong, SerializationFormat.Json, frame.body));
      } else if (frame.type === MessageType.Msg) {
        this.handleMessage(frame.body);
      }
    }
  }

  private handleMessage(body: Uint8Array): void {
    const response = decodeResponse(body);
    const pending = this.pending.get(response.transId);
    if (!pending) return;
    this.pending.delete(response.transId);
    clearTimeout(pending.timer);
    if (response.kind === "error") {
      pending.reject(new FrontDoorError(response.message, response.code));
    } else {
      pending.resolve(response.payload);
    }
  }

  private handleClose(error?: Error): void {
    this.closed = true;
    const reason = new FrontDoorError(
      error ? `Connection lost: ${error.message}` : "Connection closed",
    );
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(reason);
    }
    this.pending.clear();
  }
}

/** TLS transport over Bun sockets, buffering writes the socket could not take at once. */
export function tlsTransport(hostname: string, port: number): TransportFactory {
  return async (handlers) => {
    let backlog: Uint8Array[] = [];
    const flush = (socket: { write(data: Uint8Array): number }) => {
      while (backlog.length > 0) {
        const next = backlog[0];
        if (!next) break;
        const written = socket.write(next);
        if (written < next.length) {
          backlog[0] = next.subarray(Math.max(written, 0));
          return;
        }
        backlog = backlog.slice(1);
      }
    };
    const socket = await Bun.connect({
      hostname,
      port,
      tls: true,
      socket: {
        data: (_socket, data) => handlers.onData(new Uint8Array(data)),
        drain: (s) => flush(s),
        close: () => handlers.onClose(),
        error: (_socket, error) => handlers.onClose(error),
      },
    });
    return {
      write: (data) => {
        backlog.push(data);
        flush(socket);
      },
      close: () => socket.end(),
    };
  };
}
