import { describe, expect, test } from "bun:test";
import { AuthError, WizardsAuth } from "../../src/auth/oauth";

const config = { clientId: "id", clientSecret: "secret", baseUrl: "https://accounts.test/" };

function recorder(response: Response) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetchFn = async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return response;
  };
  return { calls, fetchFn };
}

describe("WizardsAuth", () => {
  test("posts the refresh grant with basic client auth", async () => {
    const { calls, fetchFn } = recorder(Response.json({ access_token: "a", refresh_token: "r2" }));
    const tokens = await new WizardsAuth(config, fetchFn).refresh("r1");
    expect(tokens).toEqual({ accessToken: "a", refreshToken: "r2" });
    expect(calls[0]?.url).toBe("https://accounts.test/auth/oauth/token");
    expect(new Headers(calls[0]?.init.headers).get("authorization")).toBe(
      `Basic ${btoa("id:secret")}`,
    );
    expect(calls[0]?.init.body).toBe("grant_type=refresh_token&refresh_token=r1");
  });

  test("posts the password grant", async () => {
    const { calls, fetchFn } = recorder(Response.json({ access_token: "a", refresh_token: "r" }));
    await new WizardsAuth(config, fetchFn).loginWithPassword("me@test", "pw");
    expect(calls[0]?.init.body).toBe("grant_type=password&username=me%40test&password=pw");
  });

  test("fails without echoing anything the server sent", async () => {
    const { fetchFn } = recorder(new Response("refresh_token=leak", { status: 401 }));
    const error = await new WizardsAuth(config, fetchFn).refresh("r1").catch((e: unknown) => e);
    expect(error).toBeInstanceOf(AuthError);
    expect((error as AuthError).message).toBe("Wizards login failed with HTTP 401");
  });

  test("rejects a body without tokens", async () => {
    const { fetchFn } = recorder(Response.json({}));
    await expect(new WizardsAuth(config, fetchFn).refresh("r1")).rejects.toBeInstanceOf(AuthError);
  });
});
