import { describe, expect, test } from "bun:test";
import {
  ArenaOpenError,
  openSession,
  PlayerConditions,
  SessionError,
} from "../../src/arena/session";
import type { OAuthTokens } from "../../src/auth/oauth";
import type { TokenStore } from "../../src/auth/token-store";
import { CmdType } from "../../src/gen/envelope_pb";
import { FrontDoorClient } from "../../src/protocol/connection";
import { FakeServer } from "../support/fake-server";

function memoryStore(initial?: string): TokenStore & { value: string | undefined } {
  const store = {
    value: initial,
    load: async () => store.value,
    save: async (token: string) => {
      store.value = token;
    },
    rotate: async (refresh: (token: string) => Promise<OAuthTokens>) => {
      if (!store.value) return undefined;
      const tokens = await refresh(store.value);
      store.value = tokens.refreshToken;
      return tokens;
    },
    clear: async () => {
      store.value = undefined;
    },
  };
  return store;
}

function deps(server: FakeServer, tokens = memoryStore("r1")) {
  return {
    config: { clientVersion: "1.2.3.4", platform: "Windows" },
    tokens,
    refresh: async (token: string) => ({ accessToken: `jwt-for-${token}`, refreshToken: "r2" }),
    locate: async () => ({ host: "fd.test", port: 443 }),
    connect: () => FrontDoorClient.connect(server.factory),
  };
}

describe("openSession", () => {
  test("authenticates with the refreshed token and keeps the rotated refresh token", async () => {
    const server = new FakeServer(() => ({ Attached: true, PlayerConditions: 0 }));
    const tokens = memoryStore("r1");
    await openSession(deps(server, tokens));
    expect(server.received[0]).toMatchObject({
      type: CmdType.AUTHENTICATE,
      payload: {
        ClientVersion: "1.2.3.4",
        Token: "jwt-for-r1",
        PlatformId: "Windows",
        AcceptedPolicy: false,
      },
    });
    expect(tokens.value).toBe("r2");
  });

  test("refuses to take over an attached game and closes the connection", async () => {
    const server = new FakeServer(() => ({
      Attached: false,
      PlayerConditions: PlayerConditions.OtherAttach,
    }));
    await expect(openSession(deps(server))).rejects.toBeInstanceOf(ArenaOpenError);
    await Bun.sleep(0);
    expect(server.received).toHaveLength(1);
    expect(server.closed).toBe(true);
  });

  test.each([
    ["client version", PlayerConditions.ClientVersionIncompatible, "client version"],
    ["policy update", PlayerConditions.RequiresPolicyUpdate, "policies"],
    ["queue", PlayerConditions.Queued, "queued"],
  ])("explains the %s condition", async (_, flags, text) => {
    const server = new FakeServer(() => ({ Attached: false, PlayerConditions: flags }));
    await expect(openSession(deps(server))).rejects.toThrow(text);
  });

  test("asks for login when there is no stored token", async () => {
    const server = new FakeServer();
    await expect(openSession(deps(server, memoryStore()))).rejects.toBeInstanceOf(SessionError);
  });
});
