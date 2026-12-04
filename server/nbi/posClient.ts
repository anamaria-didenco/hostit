/**
 * Client for Now Book It's older POS API, the one Function Tracker uses
 * ("IPOS Partner API"). One key per venue, sent as X-API-KEY.
 *
 *   https://ipos.nowbookit.com        live
 *   https://ipos.dev.nowbookit.com    Now Book It's test system
 *
 * The same safety rules as platformClient.ts: the real hosts are refused
 * unless this is the hosted VenueFlow server (RENDER=true) or
 * NBI_ALLOW_REAL_HOSTS=true, the live system is refused outside a production
 * server unless NBI_ALLOW_PROD_FROM_DEV=true, and NBI_POS_BASE_URL may only
 * point at this computer (a local test copy). Requests are paced with the
 * shared limiter, time out, and the key never appears in an error.
 */
import { createHash } from "node:crypto";
import {
  defaultNbiLimiter, errorFromResponse, NbiError, nbiWritesDisabled, WRITES_PAUSED_MESSAGE,
  type NbiRateLimiter, type NbiTransport,
} from "./platformClient";
import type { NbiEnv } from "./types";
import type {
  PosBooking, PosBookingList, PosBookingRequest, PosCreateResponse, PosSectionTables, PosStatus,
} from "./posTypes";

export const POS_ORIGINS: Record<NbiEnv, string> = {
  production: "https://ipos.nowbookit.com",
  uat: "https://ipos.dev.nowbookit.com",
};
const REAL_POS_HOSTS = new Set(Object.values(POS_ORIGINS).map(o => new URL(o).hostname));
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

export type PosOriginOptions = {
  /** NBI_POS_BASE_URL. */
  override?: string;
  nodeEnv?: string;
  allowProdFromDev?: boolean;
  allowRealHosts?: boolean;
};

export function posOriginOptionsFromEnv(): Required<PosOriginOptions> {
  return {
    override: process.env.NBI_POS_BASE_URL ?? "",
    nodeEnv: process.env.NODE_ENV ?? "",
    allowProdFromDev: process.env.NBI_ALLOW_PROD_FROM_DEV === "true",
    allowRealHosts: process.env.RENDER === "true" || process.env.NBI_ALLOW_REAL_HOSTS === "true",
  };
}

export const POS_REAL_HOSTS_REFUSED_MESSAGE =
  "This copy of VenueFlow isn't allowed to contact Now Book It. Only the live VenueFlow server can. (For a local test copy of Now Book It, set NBI_POS_BASE_URL.)";

/** Where POS requests go, or an NbiError("config") when not allowed. */
export function resolvePosOrigin(env: NbiEnv, opts: PosOriginOptions = posOriginOptionsFromEnv()): { origin: string; local: boolean } {
  const override = (opts.override ?? "").trim();
  if (override) {
    let u: URL;
    try { u = new URL(override); } catch {
      throw new NbiError("config", "NBI_POS_BASE_URL is not a valid address.");
    }
    const pathOk = u.pathname === "/" || u.pathname === "";
    if (!(u.protocol === "http:" || u.protocol === "https:") || !LOCAL_HOSTS.has(u.hostname) || !pathOk || u.search || u.hash || u.username || u.password) {
      throw new NbiError("config", "NBI_POS_BASE_URL may only point at this computer (for example http://127.0.0.1:5493), for a local test copy of Now Book It.");
    }
    return { origin: u.origin, local: true };
  }
  if (env !== "production" && env !== "uat") throw new NbiError("config", "Unknown Now Book It system.");
  if (!opts.allowRealHosts) throw new NbiError("config", POS_REAL_HOSTS_REFUSED_MESSAGE);
  if (env === "production" && opts.nodeEnv !== "production" && !opts.allowProdFromDev) {
    throw new NbiError("config", "The live Now Book It system can only be used from the live VenueFlow server. Use Now Book It's test system, or a local test copy.");
  }
  return { origin: POS_ORIGINS[env], local: false };
}

/** True only for the two real POS hosts (https) and this computer. */
export function isAllowedPosUrl(url: string): boolean {
  try {
    const u = new URL(url);
    if (REAL_POS_HOSTS.has(u.hostname)) return u.protocol === "https:";
    return LOCAL_HOSTS.has(u.hostname);
  } catch {
    return false;
  }
}

export type PosClientOptions = {
  env: NbiEnv;
  apiKey: string;
  transport?: NbiTransport;
  timeoutMs?: number;
  /** null turns pacing off (tests only). */
  limiter?: NbiRateLimiter | null;
  maxRetryAfterSeconds?: number;
  sleep?: (ms: number) => Promise<void>;
  origin?: PosOriginOptions;
  /** Refuse anything but GET (Preview only). */
  readOnly?: boolean;
};

function scrub(text: string, apiKey: string): string {
  return apiKey ? text.split(apiKey).join("[key]") : text;
}

/** A refusal from the POS API, which often answers 400 with plain text
 *  ("No Venue Subscribed to your App."), or 200 with isSuccess false. */
export function posErrorFromResponse(status: number, bodyText: string, retryAfter: string | null, apiKey: string): NbiError {
  const e = errorFromResponse(status, bodyText, "reservations", retryAfter, apiKey);
  if (e.detail) return e;
  let plain = bodyText.trim();
  try {
    const parsed = JSON.parse(plain);
    if (typeof parsed === "string") plain = parsed;
    else if (parsed && typeof parsed === "object" && typeof (parsed as { errorMessage?: unknown }).errorMessage === "string") plain = (parsed as { errorMessage: string }).errorMessage;
    else if (parsed && typeof parsed === "object" && typeof (parsed as { title?: unknown }).title === "string") plain = (parsed as { title: string }).title;
    else plain = "";
  } catch { /* plain text */ }
  if (!plain || plain.startsWith("<")) return e;
  const detail = scrub(plain, apiKey).slice(0, 500);
  return new NbiError(e.kind, `${e.message.replace(/\.$/, "")}: ${detail}`, { status: e.status, detail, requestId: e.requestId, code: e.code, fieldErrors: e.fieldErrors, retryAfterSeconds: e.retryAfterSeconds });
}

/** "No Venue Subscribed to your App." and the like: the key isn't linked to
 *  a venue, which is a problem with the key, not with one booking. */
export function isKeyProblem(e: NbiError): boolean {
  if (e.kind === "auth" || e.kind === "permission") return true;
  const d = (e.detail ?? "").toLowerCase();
  return e.status === 400 && (d.includes("no venue subscribed") || d.includes("not associated with a venue"));
}

const ISO_UTC_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z$/;

export type PosClient = ReturnType<typeof createPosClient>;

/** GET /Webhooks item. */
export interface PosWebhook { authenticationEnabled?: boolean; event?: string | null; locationId?: string | null; webhookUrl?: string | null }

export function createPosClient(opts: PosClientOptions) {
  const apiKey = (opts.apiKey ?? "").trim();
  if (!apiKey || !/^[\x21-\x7e]+$/.test(apiKey)) throw new NbiError("config", "The API key is missing or has characters a key can't contain.");
  const { origin, local } = resolvePosOrigin(opts.env, opts.origin ?? posOriginOptionsFromEnv());
  const transport: NbiTransport = opts.transport ?? ((url, init) => fetch(url, init));
  const timeoutMs = opts.timeoutMs ?? 15_000;
  const limiter = opts.limiter === undefined ? defaultNbiLimiter : opts.limiter;
  const maxRetryAfter = opts.maxRetryAfterSeconds ?? 10;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>(r => setTimeout(r, ms)));
  const keyId = `pos:${createHash("sha256").update(apiKey).digest("hex").slice(0, 16)}`;
  const readOnly = !!opts.readOnly || nbiWritesDisabled();

  function urlFor(path: string, query?: Record<string, string | number | boolean | undefined>): string {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(query ?? {})) if (v !== undefined && v !== "") qs.set(k, String(v));
    const s = qs.toString();
    return s ? `${origin}${path}?${s}` : `${origin}${path}`;
  }

  async function send<T>(method: "GET" | "POST" | "PATCH" | "PUT", path: string, opt: { query?: Record<string, string | number | boolean | undefined>; body?: unknown } = {}): Promise<T> {
    const url = urlFor(path, opt.query);
    if (!isAllowedPosUrl(url)) throw new NbiError("config", "That Now Book It address isn't allowed.");
    if (method !== "GET" && readOnly) {
      throw new NbiError("config", opts.readOnly ? "Preview only: nothing is sent to Now Book It." : WRITES_PAUSED_MESSAGE);
    }
    for (let attempt = 0; ; attempt++) {
      if (limiter) await limiter.acquire(keyId);
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), timeoutMs);
      let res: Response;
      try {
        const headers: Record<string, string> = { "X-API-KEY": apiKey, Accept: "application/json" };
        const init: RequestInit = { method, headers, signal: ctrl.signal, redirect: "manual" };
        if (opt.body !== undefined) {
          headers["Content-Type"] = "application/json";
          init.body = JSON.stringify(opt.body);
        }
        res = await transport(url, init);
      } catch {
        clearTimeout(timer);
        if (ctrl.signal.aborted) throw new NbiError("timeout", `Now Book It didn't answer within ${Math.round(timeoutMs / 1000)} seconds.`);
        throw new NbiError("unreachable", "Couldn't reach Now Book It.");
      }
      let text: string;
      try {
        text = await res.text();
      } catch {
        clearTimeout(timer);
        if (ctrl.signal.aborted) throw new NbiError("timeout", `Now Book It didn't answer within ${Math.round(timeoutMs / 1000)} seconds.`);
        throw new NbiError("unreachable", "The answer from Now Book It was cut off.");
      }
      clearTimeout(timer);
      if (res.status === 429) {
        const err = posErrorFromResponse(429, text, res.headers.get("retry-after"), apiKey);
        const wait = err.retryAfterSeconds ?? 60;
        if (limiter) limiter.holdKey(keyId, wait);
        if (attempt === 0 && wait <= maxRetryAfter) {
          if (!limiter) await sleep(wait * 1000);
          continue;
        }
        throw err;
      }
      if (res.status >= 200 && res.status < 300) {
        if (!text) return undefined as T;
        try {
          return JSON.parse(text) as T;
        } catch {
          throw new NbiError("server", "Now Book It sent an answer VenueFlow couldn't read.", { status: res.status });
        }
      }
      if (res.status >= 300 && res.status < 400) {
        throw new NbiError("server", "Now Book It answered with a redirect, which VenueFlow doesn't follow.", { status: res.status });
      }
      throw posErrorFromResponse(res.status, text, res.headers.get("retry-after"), apiKey);
    }
  }

  function asArray<T>(v: unknown, what: string): T[] {
    if (!Array.isArray(v)) throw new NbiError("server", `Now Book It sent ${what} in a form VenueFlow doesn't recognise.`);
    return v as T[];
  }

  /** A create or update answered 2xx but with isSuccess false. */
  function checkSuccess(r: PosCreateResponse | undefined, doing: string): PosCreateResponse {
    if (!r || typeof r !== "object") throw new NbiError("server", `Now Book It didn't say whether it ${doing}.`);
    if (r.isSuccess === false) {
      const detail = r.errorMessage ? scrub(String(r.errorMessage), apiKey).slice(0, 500) : null;
      throw new NbiError("validation", `Now Book It refused the request${detail ? `: ${detail}` : ""}`, { status: 200, detail });
    }
    return r;
  }

  return {
    origin,
    isLocal: local,
    readOnly,

    /** GET /Resources/booking-statuses */
    async getStatuses(): Promise<PosStatus[]> {
      return asArray<PosStatus>(await send<unknown>("GET", "/Resources/booking-statuses"), "statuses");
    },

    /** GET /Bookings/tables: tables free for `durationMinutes` from `at`
     *  (a UTC instant "yyyy-MM-ddTHH:mm:ss.fffZ", or a date "yyyy-MM-dd"). */
    async getTables(q: { at: string; durationMinutes: number }): Promise<PosSectionTables[]> {
      if (!(ISO_UTC_RE.test(q.at) || /^\d{4}-\d{2}-\d{2}$/.test(q.at))) throw new NbiError("config", "Bad date for the table list.");
      const duration = Math.max(15, Math.min(24 * 60, Math.round(q.durationMinutes)));
      return asArray<PosSectionTables>(await send<unknown>("GET", "/Bookings/tables", { query: { Date: q.at, Duration: duration } }), "tables");
    },

    /** GET /Bookings/{id} */
    async getBooking(id: string): Promise<PosBooking> {
      if (!id) throw new NbiError("config", "No booking id.");
      return send<PosBooking>("GET", `/Bookings/${encodeURIComponent(id)}`);
    },

    /** GET /Bookings for bookings on these days (UTC instants). */
    async listBookings(q: { startUtc: string; endUtc: string } | { updatedFromUtc: string; updatedToUtc: string }): Promise<PosBooking[]> {
      const query = "startUtc" in q
        ? { StartDate: q.startUtc, EndDate: q.endUtc, IncludeCustomerDetails: false }
        : { UpdatedFromDate: q.updatedFromUtc, UpdatedToDate: q.updatedToUtc, IncludeCustomerDetails: false };
      for (const v of Object.values(query)) if (typeof v === "string" && !ISO_UTC_RE.test(v)) throw new NbiError("config", "Bad date for the booking list.");
      const r = await send<PosBookingList>("GET", "/Bookings", { query });
      return Array.isArray(r?.bookings) ? r!.bookings! : [];
    },

    /** POST /Bookings: a booking that takes the tables named, whatever the
     *  online availability (as Function Tracker does). */
    async createBooking(body: PosBookingRequest): Promise<PosCreateResponse> {
      return checkSuccess(await send<PosCreateResponse>("POST", "/Bookings", { body }), "added the booking");
    },

    /** POST /Bookings/UpdateBookingAsync: the whole booking, `bookingId`
     *  being Now Book It's id. */
    async updateBooking(body: PosBookingRequest & { bookingId: string }): Promise<PosCreateResponse> {
      if (!body.bookingId) throw new NbiError("config", "No booking id.");
      return checkSuccess(await send<PosCreateResponse>("POST", "/Bookings/UpdateBookingAsync", { body }), "changed the booking");
    },

    /** GET /Webhooks: this key's subscriptions. */
    async listWebhooks(): Promise<PosWebhook[]> {
      const r = await send<unknown>("GET", "/Webhooks");
      return Array.isArray(r) ? (r as PosWebhook[]) : [];
    },

    /** POST /Webhooks, or PUT /Webhooks/{event} when one exists: Now Book It
     *  calls `webhookUrl` when the event happens. It first checks the address
     *  with GET ?challenge=…&verify_token=<securityToken>. */
    async subscribe(event: "BOOKING_UPDATED" | "BOOKING_CREATED", webhookUrl: string, securityToken: string, exists: boolean): Promise<void> {
      if (!/^https:\/\//.test(webhookUrl)) throw new NbiError("config", "Now Book It can only call an https address.");
      const r = exists
        ? await send<{ errorMessage?: string | null }>("PUT", `/Webhooks/${event}`, { body: { webhookUrl, securityToken } })
        : await send<{ errorMessage?: string | null }>("POST", "/Webhooks", { body: { event, webhookUrl, securityToken } });
      if (r && typeof r === "object" && r.errorMessage) throw new NbiError("validation", `Now Book It refused the request: ${scrub(String(r.errorMessage), apiKey).slice(0, 300)}`, { status: 200, detail: String(r.errorMessage).slice(0, 300) });
    },

    /** PATCH /Bookings/{id}/updatestatus (a status name). */
    async updateStatus(id: string, status: string): Promise<void> {
      if (!id || !status) throw new NbiError("config", "No booking id or status.");
      await send<unknown>("PATCH", `/Bookings/${encodeURIComponent(id)}/updatestatus`, { body: { status } });
    },
  };
}
