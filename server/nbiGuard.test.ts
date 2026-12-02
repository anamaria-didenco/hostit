import { describe, it, expect } from "vitest";
import http from "node:http";
import https from "node:https";
import { request as namedHttpsRequest } from "node:https";
import axios from "axios";
import { BLOCKED_NBI_MESSAGE, isNowBookItHost } from "./test/blockRealNbi";

/**
 * The vitest setup file (server/test/blockRealNbi.ts) must stop every test
 * from reaching a real NowBookIt server, whichever HTTP client it uses. Each
 * call below throws before any connection is opened.
 */
describe("tests can never call a real NowBookIt server", () => {
  const blocked = new RegExp(BLOCKED_NBI_MESSAGE.slice(0, 40).replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));

  it("fetch to the platform API, its test system, the widget API and the old partner API all throw", async () => {
    for (const url of [
      "https://platform.nowbookit.com/api/reservations/venue/1/tags",
      "https://platform.uat.nowbookit.com/api/reservations/venue/1/tags",
      "https://api.nowbookit.com/bookings/get-schedule/venue/1",
      "https://bookings.nowbookit.com/",
      "https://ipos.nowbookit.com/Bookings",
      "https://ipos.dev.nowbookit.com/Bookings",
      "HTTPS://PLATFORM.NOWBOOKIT.COM./api",
    ]) {
      await expect(fetch(url), url).rejects.toThrow(blocked);
    }
  });

  it("fetch with a URL object or a Request throws too", async () => {
    await expect(fetch(new URL("https://platform.nowbookit.com/api/comms/webhooks/events"))).rejects.toThrow(blocked);
    await expect(fetch(new Request("https://platform.nowbookit.com/api/comms/webhooks/events", { method: "GET" }))).rejects.toThrow(blocked);
  });

  it("node http and https requests throw", () => {
    expect(() => https.request("https://platform.nowbookit.com/api/reservations")).toThrow(blocked);
    expect(() => https.get({ hostname: "platform.uat.nowbookit.com", path: "/api/reservations" })).toThrow(blocked);
    expect(() => http.request({ host: "api.nowbookit.com:80", path: "/" })).toThrow(blocked);
    expect(() => http.get("http://bookings.nowbookit.com/")).toThrow(blocked);
    expect(() => namedHttpsRequest("https://platform.nowbookit.com/")).toThrow(blocked);
  });

  it("axios (node http adapter) throws, direct or through a proxy", async () => {
    await expect(axios.get("https://platform.nowbookit.com/api/reservations/venue/1/tags", { proxy: false })).rejects.toThrow(blocked);
    await expect(axios.get("http://api.nowbookit.com/bookings", { proxy: { protocol: "http", host: "127.0.0.1", port: 9 } })).rejects.toThrow(blocked);
  });

  it("a request sent through a proxy is still matched by its real address", () => {
    expect(() => http.request({ hostname: "127.0.0.1", port: 9, path: "https://platform.nowbookit.com/api/reservations" })).toThrow(blocked);
    expect(() => http.request({ hostname: "127.0.0.1", port: 9, path: "/", headers: { Host: "platform.nowbookit.com" } })).toThrow(blocked);
  });

  it("only nowbookit.com hosts are matched", () => {
    expect(isNowBookItHost("nowbookit.com")).toBe(true);
    expect(isNowBookItHost("platform.nowbookit.com")).toBe(true);
    expect(isNowBookItHost("a.b.nowbookit.com")).toBe(true);
    expect(isNowBookItHost("127.0.0.1")).toBe(false);
    expect(isNowBookItHost("localhost")).toBe(false);
    expect(isNowBookItHost("nowbookit.com.example.test")).toBe(false);
    expect(isNowBookItHost("notnowbookit.com")).toBe(false);
  });
});
