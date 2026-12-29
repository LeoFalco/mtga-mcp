import { WizardsAuth } from "../auth/oauth";
import { fileTokenStore } from "../auth/token-store";
import { loadConfig } from "../config";
import { FrontDoorClient, tlsTransport } from "../protocol/connection";
import { ringDoorbell } from "./doorbell";
import { openSession } from "./session";

/** Runs one task inside a fresh session and always closes it afterwards. */
export async function withSession<T>(task: (client: FrontDoorClient) => Promise<T>): Promise<T> {
  const config = await loadConfig();
  const auth = new WizardsAuth({
    clientId: config.clientId,
    clientSecret: config.clientSecret,
    baseUrl: config.accountsBaseUrl,
  });
  const client = await openSession({
    config,
    tokens: fileTokenStore(),
    refresh: (token) => auth.refresh(token),
    locate: () => ringDoorbell(config),
    connect: ({ host, port }) => FrontDoorClient.connect(tlsTransport(host, port)),
  });
  try {
    return await task(client);
  } finally {
    client.close();
  }
}
