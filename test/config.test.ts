import { describe, expect, test } from "bun:test";
import { ConfigError, loadConfig, parseClientVersion } from "../src/config";

const env = { MTGA_CLIENT_ID: "id", MTGA_CLIENT_SECRET: "s", MTGA_DOORBELL_CODE: "c" };

describe("loadConfig", () => {
  test("lists every missing variable", async () => {
    await expect(loadConfig({}, async () => undefined)).rejects.toThrow(
      "Missing environment variables: MTGA_CLIENT_ID, MTGA_CLIENT_SECRET, MTGA_DOORBELL_CODE",
    );
  });

  test("detects the client version from the player log", async () => {
    const config = await loadConfig(env, async () => "foo\nVersion: 2026.66.20.15161\nbar");
    expect(config.clientVersion).toBe("2026.66.20.15161");
    expect(config.platform).toBe("Windows");
  });

  test("prefers MTGA_CLIENT_VERSION", async () => {
    const config = await loadConfig(
      { ...env, MTGA_CLIENT_VERSION: "1.2.3.4" },
      async () => "Version: 9.9.9.9",
    );
    expect(config.clientVersion).toBe("1.2.3.4");
  });

  test("fails when the version cannot be found", async () => {
    await expect(loadConfig(env, async () => undefined)).rejects.toBeInstanceOf(ConfigError);
  });
});

test("parseClientVersion ignores other version lines", () => {
  expect(parseClientVersion("Driver Version: 32.0.16.1088")).toBeUndefined();
});
