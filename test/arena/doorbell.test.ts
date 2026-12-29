import { describe, expect, test } from "bun:test";
import {
  contentVersion,
  DoorbellError,
  parseFrontDoorUri,
  ringDoorbell,
} from "../../src/arena/doorbell";

const config = {
  doorbellUrl: "https://doorbell.test",
  doorbellCode: "code",
  clientVersion: "2026.66.20.15161",
  platform: "Windows",
};

describe("ringDoorbell", () => {
  test("posts the v2 ring request and returns the Front Door address", async () => {
    let sent: { url: string; body: unknown } | undefined;
    const fetchFn = async (url: string, init: RequestInit) => {
      sent = { url, body: JSON.parse(String(init.body)) };
      return Response.json({ FdURI: "tcp://fd.test:9405" });
    };
    expect(await ringDoorbell(config, fetchFn)).toEqual({ host: "fd.test", port: 9405 });
    expect(sent?.url).toBe("https://doorbell.test/api/v2/ring");
    expect(sent?.body).toMatchObject({
      code: "code",
      environment: "Prod",
      clientVersion: "2026.66.20",
      platform: "Windows",
    });
  });

  test("accepts the lower-case fdURI key", async () => {
    const fetchFn = async () =>
      Response.json({ fdURI: "tcp://fd.test:30010", bundleManifests: [] });
    expect(await ringDoorbell(config, fetchFn)).toEqual({ host: "fd.test", port: 30010 });
  });

  test("fails when the response has no Front Door address", async () => {
    const fetchFn = async () => Response.json({ bundleManifests: [] });
    await expect(ringDoorbell(config, fetchFn)).rejects.toThrow("Doorbell response has no FdURI");
  });

  test("fails on HTTP errors", async () => {
    const fetchFn = async () => new Response("", { status: 500 });
    await expect(ringDoorbell(config, fetchFn)).rejects.toBeInstanceOf(DoorbellError);
  });
});

test("parseFrontDoorUri falls back to port 443", () => {
  expect(parseFrontDoorUri("fd.test")).toEqual({ host: "fd.test", port: 443 });
});

test("contentVersion keeps three components", () => {
  expect(contentVersion("1.2.3.4")).toBe("1.2.3");
});
