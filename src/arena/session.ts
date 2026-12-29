import type { OAuthTokens } from "../auth/oauth";
import type { TokenStore } from "../auth/token-store";
import type { Config } from "../config";
import { CmdType } from "../gen/envelope_pb";
import type { FrontDoorClient } from "../protocol/connection";
import type { FrontDoorAddress } from "./doorbell";

/** Bit flags from the Front Door session response. */
export const PlayerConditions = {
  ClientVersionIncompatible: 1,
  DataVersionIncompatible: 2,
  Queued: 4,
  OtherAttach: 8,
  RequiresPolicyUpdate: 16,
} as const;

export class SessionError extends Error {
  override readonly name: string = "SessionError";
}

export class ArenaOpenError extends SessionError {
  override readonly name = "ArenaOpenError";

  constructor() {
    super("Another session is attached to this account. Close MTG Arena and try again.");
  }
}

export interface SessionDeps {
  readonly config: Pick<Config, "clientVersion" | "platform">;
  readonly tokens: TokenStore;
  readonly refresh: (refreshToken: string) => Promise<OAuthTokens>;
  readonly locate: () => Promise<FrontDoorAddress>;
  readonly connect: (address: FrontDoorAddress) => Promise<FrontDoorClient>;
}

/**
 * Opens an authenticated Front Door session. It never takes over a session that is
 * already attached (the game client would), so an open game is never disconnected.
 */
export async function openSession(deps: SessionDeps): Promise<FrontDoorClient> {
  const stored = await deps.tokens.load();
  if (!stored) throw new SessionError("Not logged in. Run: bun run login");
  const tokens = await deps.refresh(stored);
  await deps.tokens.save(tokens.refreshToken);

  const client = await deps.connect(await deps.locate());
  try {
    const session = await client.request(CmdType.AUTHENTICATE, {
      ClientVersion: deps.config.clientVersion,
      Token: tokens.accessToken,
      PlatformId: deps.config.platform,
      AcceptedPolicy: false,
    });
    assertAttached(session);
    return client;
  } catch (error) {
    client.close();
    throw error;
  }
}

function assertAttached(session: unknown): void {
  const { Attached, PlayerConditions: conditions } = (session ?? {}) as {
    Attached?: unknown;
    PlayerConditions?: unknown;
  };
  const flags = typeof conditions === "number" ? conditions : 0;
  if (flags & PlayerConditions.OtherAttach) throw new ArenaOpenError();
  if (
    flags &
    (PlayerConditions.ClientVersionIncompatible | PlayerConditions.DataVersionIncompatible)
  ) {
    throw new SessionError("The server rejected this client version. Update MTGA_CLIENT_VERSION.");
  }
  if (flags & PlayerConditions.RequiresPolicyUpdate) {
    throw new SessionError("Accept the updated Wizards policies in the game client first.");
  }
  if (flags & PlayerConditions.Queued) {
    throw new SessionError("The server queued this login. Try again in a few minutes.");
  }
  if (Attached !== true) throw new SessionError("The server did not attach the session.");
}
