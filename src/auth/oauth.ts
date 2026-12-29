export interface OAuthTokens {
  readonly accessToken: string;
  readonly refreshToken: string;
}

export interface OAuthClientConfig {
  readonly clientId: string;
  readonly clientSecret: string;
  readonly baseUrl: string;
}

export class AuthError extends Error {
  override readonly name = "AuthError";

  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

type Fetch = (input: string, init: RequestInit) => Promise<Response>;

/** Below the token lock's stale age (30 s), so a hung call never outlives its lock. */
export const TOKEN_TIMEOUT_MS = 20_000;

/** OAuth client for the Wizards account service, mirroring the game client's token calls. */
export class WizardsAuth {
  constructor(
    private readonly config: OAuthClientConfig,
    private readonly fetchFn: Fetch = fetch,
  ) {}

  loginWithPassword(username: string, password: string): Promise<OAuthTokens> {
    return this.token({ grant_type: "password", username, password });
  }

  refresh(refreshToken: string): Promise<OAuthTokens> {
    return this.token({ grant_type: "refresh_token", refresh_token: refreshToken });
  }

  private async token(form: Record<string, string>): Promise<OAuthTokens> {
    const basic = btoa(`${this.config.clientId}:${this.config.clientSecret}`);
    const response = await this.fetchFn(new URL("auth/oauth/token", this.config.baseUrl).href, {
      method: "POST",
      signal: AbortSignal.timeout(TOKEN_TIMEOUT_MS),
      headers: {
        Authorization: `Basic ${basic}`,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams(form).toString(),
    });
    if (!response.ok) {
      throw new AuthError(`Wizards login failed with HTTP ${response.status}`, response.status);
    }
    const body: unknown = await response.json();
    return parseTokens(body);
  }
}

function parseTokens(body: unknown): OAuthTokens {
  if (typeof body === "object" && body !== null) {
    const { access_token: accessToken, refresh_token: refreshToken } = body as Record<
      string,
      unknown
    >;
    if (typeof accessToken === "string" && typeof refreshToken === "string") {
      return { accessToken, refreshToken };
    }
  }
  throw new AuthError("Wizards login returned an unexpected body", 200);
}
