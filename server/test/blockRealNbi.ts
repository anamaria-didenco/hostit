/**
 * Vitest setup file (vitest.config.ts → test.setupFiles): no test may ever
 * reach a real NowBookIt server. Any request to a *.nowbookit.com host —
 * through fetch, node's http / https modules (which axios and most other
 * clients use underneath), http2, or a raw net / tls socket (made by
 * net.connect, or with new net.Socket() and connected after) — throws before
 * a connection is made.
 *
 * Tests talk to the in-process fake instead (server/nbi/testing/fakeNbi.ts).
 */
import http from "node:http";
import http2 from "node:http2";
import https from "node:https";
import net from "node:net";
import tls from "node:tls";
import { syncBuiltinESMExports } from "node:module";

export const BLOCKED_NBI_MESSAGE = "Blocked in tests: requests to NowBookIt servers are not allowed. Use the fake NowBookIt (server/nbi/testing/fakeNbi.ts).";

/** True for nowbookit.com and every host under it. */
export function isNowBookItHost(hostname: string): boolean {
  const h = hostname.trim().toLowerCase().replace(/\.$/, "").replace(/^\[|\]$/g, "");
  return h === "nowbookit.com" || h.endsWith(".nowbookit.com");
}

function hostOf(target: unknown): string | null {
  try {
    if (typeof target === "string") return new URL(target).hostname;
    if (target instanceof URL) return target.hostname;
    if (target && typeof target === "object") {
      const t = target as { url?: unknown; hostname?: unknown; host?: unknown };
      // A Request object (fetch) carries its URL.
      if (typeof t.url === "string") return new URL(t.url).hostname;
      // http.request options.
      if (typeof t.hostname === "string") return t.hostname;
      if (typeof t.host === "string") return t.host.replace(/:\d+$/, "");
      // tls.connect's name for the server it expects (SNI).
      const sn = (target as { servername?: unknown }).servername;
      if (typeof sn === "string") return sn;
    }
  } catch { /* not a URL: let the real call decide */ }
  return null;
}

/** Through a proxy, http.request goes to the proxy's host with the real
 *  address in `path` ("https://platform.nowbookit.com/…") or the Host header. */
function proxiedHosts(o: unknown): string[] {
  if (!o || typeof o !== "object" || o instanceof URL) return [];
  const t = o as { path?: unknown; headers?: unknown };
  const out: string[] = [];
  if (typeof t.path === "string" && /^https?:\/\//i.test(t.path)) {
    const h = hostOf(t.path);
    if (h) out.push(h);
  }
  if (t.headers && typeof t.headers === "object") {
    for (const [k, v] of Object.entries(t.headers as Record<string, unknown>)) {
      if (k.toLowerCase() === "host" && typeof v === "string") out.push(v.replace(/:\d+$/, ""));
    }
  }
  return out;
}

/** tls.connect options may name the server twice: `host` and `servername`. */
function tlsNames(o: unknown): string[] {
  if (!o || typeof o !== "object" || o instanceof URL) return [];
  const t = o as { host?: unknown; servername?: unknown };
  return [t.host, t.servername].filter((x): x is string => typeof x === "string").map(h => h.replace(/:\d+$/, ""));
}

function assertNotNbi(target: unknown, options?: unknown): void {
  const hosts = [hostOf(target), hostOf(options), ...proxiedHosts(target), ...proxiedHosts(options), ...tlsNames(target), ...tlsNames(options)];
  const hit = hosts.find(h => h && isNowBookItHost(h));
  if (hit) throw new Error(`${BLOCKED_NBI_MESSAGE} (${hit})`);
}

const realFetch = globalThis.fetch;
if (realFetch && !(realFetch as { __nbiGuard?: boolean }).__nbiGuard) {
  const guarded = (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    assertNotNbi(input);
    return realFetch(input, init);
  }) as typeof fetch & { __nbiGuard?: boolean };
  guarded.__nbiGuard = true;
  globalThis.fetch = guarded;
}

for (const mod of [http, https] as Array<typeof http>) {
  const m = mod as typeof http & { __nbiGuard?: boolean };
  if (m.__nbiGuard) continue;
  const realRequest = m.request;
  const realGet = m.get;
  m.request = ((target: unknown, options?: unknown, cb?: unknown) => {
    assertNotNbi(target, options);
    return (realRequest as (...a: unknown[]) => http.ClientRequest)(target, options, cb);
  }) as typeof http.request;
  m.get = ((target: unknown, options?: unknown, cb?: unknown) => {
    assertNotNbi(target, options);
    return (realGet as (...a: unknown[]) => http.ClientRequest)(target, options, cb);
  }) as typeof http.get;
  m.__nbiGuard = true;
}
// Raw sockets: net.connect(port, host) / net.connect({ host }), tls.connect
// the same (plus servername), http2.connect(authority).
type Connector = (...a: unknown[]) => unknown;
function guardConnector<T extends object>(mod: T, names: (keyof T)[]): void {
  const m = mod as T & { __nbiGuard?: boolean };
  if (m.__nbiGuard) return;
  for (const name of names) {
    const real = mod[name] as unknown as Connector;
    if (typeof real !== "function") continue;
    (mod as Record<keyof T, unknown>)[name] = function guarded(this: unknown, ...args: unknown[]) {
      const [a, b, c] = args;
      if (typeof a === "number" || (typeof a === "string" && /^\d+$/.test(a))) {
        // (port, host, options?) form: the host is a bare name, not a URL.
        if (typeof b === "string" && isNowBookItHost(b)) throw new Error(`${BLOCKED_NBI_MESSAGE} (${b})`);
        assertNotNbi(undefined, typeof b === "object" ? b : c);
      } else {
        assertNotNbi(a, b);
      }
      return real.apply(this, args);
    };
  }
  m.__nbiGuard = true;
}
guardConnector(net, ["connect", "createConnection"]);
guardConnector(tls, ["connect"]);
guardConnector(http2, ["connect"]);

// Every net and tls socket connects through net.Socket.prototype.connect,
// including `new net.Socket().connect(...)`: (options), (port, host) or
// net.connect's own [options, callback] pair. A path is a local pipe.
const SocketProto = net.Socket.prototype as net.Socket & { connect: Connector & { __nbiGuard?: boolean } };
if (!SocketProto.connect.__nbiGuard) {
  const realConnect = SocketProto.connect;
  const guarded = function connect(this: net.Socket, ...args: unknown[]) {
    const [a, b] = Array.isArray(args[0]) ? (args[0] as unknown[]) : args;
    if (typeof a === "number" || (typeof a === "string" && /^\d+$/.test(a))) {
      if (typeof b === "string" && isNowBookItHost(b)) throw new Error(`${BLOCKED_NBI_MESSAGE} (${b})`);
    } else if (a && typeof a === "object") {
      assertNotNbi(a);
    }
    return realConnect.apply(this, args);
  } as Connector & { __nbiGuard?: boolean };
  guarded.__nbiGuard = true;
  SocketProto.connect = guarded as typeof SocketProto.connect;
}

// Named ESM imports (`import { request } from "node:https"`) see the patch too.
syncBuiltinESMExports();
