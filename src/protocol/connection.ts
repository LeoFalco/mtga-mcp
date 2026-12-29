import type { CmdType } from "../gen/envelope_pb";
import { decodeResponse, encodeCommand, ResponseDecodeError } from "./envelope";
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
  /** Same default the game client uses to open the socket. */
  readonly connectTimeoutMs?: number;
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
    const early: ((client: FrontDoorClient) => void)[] = [];
    const dispatch = (event: (client: FrontDoorClient) => void) => {
      if (client) event(client);
      else early.push(event);
    };
    const transport = await withConnectTimeout(
      factory({
        onData: (chunk) => dispatch((c) => c.handleData(chunk)),
        onClose: (error) => dispatch((c) => c.handleClose(error)),
      }),
      options.connectTimeoutMs ?? 10_000,
    );
    client = new FrontDoorClient(transport, options.requestTimeoutMs ?? 20_000);
    for (const event of early) event(client);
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
        const format = frame.format ?? SerializationFormat.Json;
        this.transport.write(encodeFrame(MessageType.Pong, format, frame.body));
      } else if (frame.type === MessageType.Msg) {
        // Like the game (FrontDoorConnectionAWS.HandleTcpEvent), read every message as a protobuf
        // Response whatever the format bits say; the reply's own payload says JSON or protobuf.
        this.handleMessage(frame.body);
      }
    }
  }

  private handleMessage(body: Uint8Array): void {
    let response: ReturnType<typeof decodeResponse>;
    try {
      response = decodeResponse(body);
    } catch (error) {
      // Fail the request at once when the reply names it; otherwise the reply matches nothing.
      const transId = error instanceof ResponseDecodeError ? error.transId : undefined;
      const pending = transId === undefined ? undefined : this.take(transId);
      // The parser message can quote the payload, which may hold a session ticket.
      pending?.reject(new FrontDoorError("Could not decode the reply"));
      return;
    }
    const pending = this.take(response.transId);
    if (!pending) return;
    if (response.kind === "error") {
      pending.reject(new FrontDoorError(response.message, response.code));
    } else {
      pending.resolve(response.payload);
    }
  }

  private take(transId: string): Pending | undefined {
    const pending = this.pending.get(transId);
    if (!pending) return undefined;
    this.pending.delete(transId);
    clearTimeout(pending.timer);
    return pending;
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

function withConnectTimeout(pending: Promise<Transport>, ms: number): Promise<Transport> {
  return new Promise((resolve, reject) => {
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      reject(new FrontDoorError("Connection timed out"));
    }, ms);
    pending.then(
      (transport) => {
        clearTimeout(timer);
        if (timedOut) transport.close();
        else resolve(transport);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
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
