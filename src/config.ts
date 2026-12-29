import { homedir } from "node:os";
import { join } from "node:path";

export interface Config {
  readonly clientId: string;
  readonly clientSecret: string;
  readonly doorbellCode: string;
  readonly clientVersion: string;
  readonly platform: string;
  readonly accountsBaseUrl: string;
  readonly doorbellUrl: string;
}

export class ConfigError extends Error {
  override readonly name = "ConfigError";
}

type Env = Record<string, string | undefined>;

const REQUIRED = ["MTGA_CLIENT_ID", "MTGA_CLIENT_SECRET", "MTGA_DOORBELL_CODE"] as const;

export function defaultPlayerLogPath(): string {
  return join(homedir(), "AppData", "LocalLow", "Wizards Of The Coast", "MTGA", "Player.log");
}

/** Reads the client version the game wrote to its own log on its last start. */
export function parseClientVersion(log: string): string | undefined {
  return /^Version: (\d+\.\d+\.\d+\.\d+)/m.exec(log)?.[1];
}

export async function loadConfig(
  env: Env = Bun.env,
  readPlayerLog: () => Promise<string | undefined> = readDefaultPlayerLog,
): Promise<Config> {
  const missing = REQUIRED.filter((name) => !env[name]);
  if (missing.length > 0) {
    throw new ConfigError(`Missing environment variables: ${missing.join(", ")}`);
  }
  const clientVersion =
    env["MTGA_CLIENT_VERSION"] ?? parseClientVersion((await readPlayerLog()) ?? "");
  if (!clientVersion) {
    throw new ConfigError(
      "Could not detect the Arena client version. Start the game once or set MTGA_CLIENT_VERSION.",
    );
  }
  return {
    clientId: env["MTGA_CLIENT_ID"] ?? "",
    clientSecret: env["MTGA_CLIENT_SECRET"] ?? "",
    doorbellCode: env["MTGA_DOORBELL_CODE"] ?? "",
    clientVersion,
    platform: env["MTGA_PLATFORM"] ?? "Windows",
    accountsBaseUrl: env["MTGA_ACCOUNTS_URL"] ?? "https://api.platform.wizards.com/",
    doorbellUrl: env["MTGA_DOORBELL_URL"] ?? "https://doorbellprod.w2.mtgarena.com/",
  };
}

async function readDefaultPlayerLog(): Promise<string | undefined> {
  const file = Bun.file(defaultPlayerLogPath());
  return (await file.exists()) ? file.text() : undefined;
}
