#!/usr/bin/env bun
import { WizardsAuth } from "../auth/oauth";
import { fileTokenStore } from "../auth/token-store";
import { loadConfig } from "../config";

/** Interactive login: asks for the Wizards e-mail and password and keeps only the refresh token. */
const config = await loadConfig();
const email = prompt("Wizards account e-mail:")?.trim();
if (!email) throw new Error("E-mail is required");
const password = await readHidden("Password: ");

const auth = new WizardsAuth({
  clientId: config.clientId,
  clientSecret: config.clientSecret,
  baseUrl: config.accountsBaseUrl,
});
const tokens = await auth.loginWithPassword(email, password);
await fileTokenStore().save(tokens.refreshToken);
console.log("Logged in. The refresh token was saved; the password was not.");

async function readHidden(label: string): Promise<string> {
  const stdin = process.stdin;
  if (!stdin.isTTY) throw new Error("Run the login in an interactive terminal.");
  process.stdout.write(label);
  stdin.setRawMode(true);
  stdin.resume();
  let value = "";
  try {
    for await (const chunk of stdin) {
      for (const char of String(chunk)) {
        if (char === "\r" || char === "\n") return value;
        if (char === "\x03") {
          process.exitCode = 130;
          throw new Error("Login cancelled");
        }
        value = char === "\x7f" || char === "\b" ? value.slice(0, -1) : value + char;
      }
    }
    return value;
  } finally {
    stdin.setRawMode(false);
    stdin.pause();
    process.stdout.write("\n");
  }
}
