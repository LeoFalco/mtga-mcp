import type { Config } from "../config";

export interface FrontDoorAddress {
  readonly host: string;
  readonly port: number;
}

export class DoorbellError extends Error {
  override readonly name = "DoorbellError";
}

type Fetch = (input: string, init: RequestInit) => Promise<Response>;

/** Asks the doorbell service which Front Door server this client version should use. */
export async function ringDoorbell(
  config: Pick<Config, "doorbellUrl" | "doorbellCode" | "clientVersion" | "platform">,
  fetchFn: Fetch = fetch,
): Promise<FrontDoorAddress> {
  const response = await fetchFn(new URL("api/v2/ring", config.doorbellUrl).href, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      code: config.doorbellCode,
      environment: "Prod",
      clientVersion: contentVersion(config.clientVersion),
      platform: config.platform,
      playerId: crypto.randomUUID(),
    }),
  });
  if (!response.ok) throw new DoorbellError(`Doorbell failed with HTTP ${response.status}`);
  const body: unknown = await response.json();
  // The service has sent this key both as `FdURI` and as `fdURI`.
  const fields = typeof body === "object" && body !== null ? (body as Record<string, unknown>) : {};
  const uri = fields["fdURI"] ?? fields["FdURI"];
  if (typeof uri !== "string") throw new DoorbellError("Doorbell response has no FdURI");
  return parseFrontDoorUri(uri);
}

export function parseFrontDoorUri(uri: string): FrontDoorAddress {
  const [host, rawPort] = uri.replace(/^tcp:\/\//, "").split(":");
  if (!host) throw new DoorbellError("Invalid Front Door address");
  const port = Number.parseInt(rawPort ?? "", 10);
  return { host, port: Number.isFinite(port) && port > 0 ? port : 443 };
}

/** The doorbell expects only the first three version components. */
export function contentVersion(clientVersion: string): string {
  return clientVersion.split(".").slice(0, 3).join(".");
}
