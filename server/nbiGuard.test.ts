import { describe, it, expect } from "vitest";
import http from "node:http";
import http2 from "node:http2";
import https from "node:https";
import net from "node:net";
import tls from "node:tls";
import { request as namedHttpsRequest } from "node:https";
import { connect as namedNetConnect } from "node:net";
import dns from "node:dns";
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

  it("raw net sockets throw, in every argument form", () => {
    expect(() => net.connect(443, "platform.nowbookit.com")).toThrow(blocked);
    expect(() => net.connect({ host: "platform.uat.nowbookit.com", port: 443 })).toThrow(blocked);
    expect(() => net.createConnection({ host: "api.nowbookit.com", port: 80 })).toThrow(blocked);
    expect(() => net.createConnection(80, "bookings.nowbookit.com.")).toThrow(blocked);
    expect(() => namedNetConnect(443, "platform.nowbookit.com")).toThrow(blocked);
  });

  it("tls sockets throw, by host or by the server name they expect", () => {
    expect(() => tls.connect(443, "platform.nowbookit.com")).toThrow(blocked);
    expect(() => tls.connect({ host: "platform.nowbookit.com", port: 443 })).toThrow(blocked);
    expect(() => tls.connect({ host: "127.0.0.1", port: 9, servername: "platform.nowbookit.com" })).toThrow(blocked);
    expect(() => tls.connect(9, "127.0.0.1", { servername: "platform.uat.nowbookit.com" })).toThrow(blocked);
  });

  it("a socket made first and connected after throws too", () => {
    // Our own lookup answers with an error, and the name lookup is stopped
    // too, so nothing is resolved or sent even if the guard missed it.
    const stop = (_h: string, _o: unknown, cb: (e: Error) => void) => cb(new Error("lookup stopped, nothing sent"));
    const realLookup = dns.lookup;
    (dns as { lookup: unknown }).lookup = () => { throw new Error("dns.lookup must not run"); };
    try {
      const plain = new net.Socket();
      plain.on("error", () => {});
      expect(() => plain.connect({ host: "platform.nowbookit.com", port: 443, lookup: stop as never })).toThrow(blocked);
      // A tls socket connects the same way.
      const secure = new tls.TLSSocket(undefined as unknown as net.Socket);
      secure.on("error", () => {});
      expect(() => secure.connect({ host: "platform.uat.nowbookit.com", port: 443, lookup: stop as never })).toThrow(blocked);
    } finally {
      (dns as { lookup: unknown }).lookup = realLookup;
    }
  });

  it("http2 sessions throw", () => {
    expect(() => http2.connect("https://platform.nowbookit.com")).toThrow(blocked);
    expect(() => http2.connect(new URL("https://platform.uat.nowbookit.com/api/reservations"))).toThrow(blocked);
  });

  it("a socket to this computer still works", async () => {
    const server = net.createServer(s => s.end("hi"));
    await new Promise<void>(r => server.listen(0, "127.0.0.1", () => r()));
    const port = (server.address() as net.AddressInfo).port;
    const said = await new Promise<string>((resolve, reject) => {
      const sock = net.connect(port, "127.0.0.1");
      let got = "";
      sock.on("data", d => { got += d.toString(); });
      sock.on("end", () => resolve(got));
      sock.on("error", reject);
    });
    server.close();
    expect(said).toBe("hi");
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
