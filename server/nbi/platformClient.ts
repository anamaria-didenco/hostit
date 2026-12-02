/**
 * Client for Now Book It's platform API (one Bearer key per venue).
 *
 *   Reservations  {origin}/api/reservations/venue/{venueId}/…
 *   Webhooks      {origin}/api/comms/…
 *
 * {origin} is https://platform.nowbookit.com, or https://platform.uat.nowbookit.com
 * for Now Book It's test system. NBI_PLATFORM_BASE_URL may replace it, but only
 * with an address on this computer (a local fake for tests and try-outs).
 *
 * Both real hosts are refused unless this is the hosted VenueFlow server
 * (Render sets RENDER=true) or NBI_ALLOW_REAL_HOSTS=true, so a local or test
 * copy of VenueFlow never calls Now Book It, even with NODE_ENV=production.
 * On top of that, the live system is refused outside a production server
 * unless NBI_ALLOW_PROD_FROM_DEV=true, so a developer's laptop can't write
 * into a real diary by accident.
 *
 * Every request is paced (per key and overall), has a timeout, honours a 429's
 * Retry-After, and failures come back as an NbiError with a kind. The key is
 * never logged and is scrubbed from any error text.
 */
import { createHash } from "node:crypto";
import type {
  AvailabilityDay, AvailabilityQuery, CancelledReservation, CreateReservationRequest, NbiEnv,
  NbiErrorBody, NbiErrorKind, Reservation, ReservationStatus, UpdateReservationRequest, VenueTag,
  WebhookEventsResponse,
} from "./types";

export const NBI_ORIGINS: Record<NbiEnv, string> = {
  production: "https://platform.nowbookit.com",
  uat: "https://platform.uat.nowbookit.com",
};
const REAL_HOSTS = new Set(Object.values(NBI_ORIGINS).map(o => new URL(o).hostname));
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

export class NbiError extends Error {
  readonly kind: NbiErrorKind;
  /** HTTP status, when Now Book It answered. */
  readonly status: number | null;
  /** Now Book It's own words (`detail`, or `message`), key scrubbed. */
  readonly detail: string | null;
  /** Quote this to Now Book It. Absent on 409/501 bodies. */
  readonly requestId: string | null;
  readonly code: string | null;
  /** Validation errors keyed by field path. */
  readonly fieldErrors: Record<string, string[]> | null;
  readonly retryAfterSeconds: number | null;
  constructor(kind: NbiErrorKind, message: string, extra: Partial<Pick<NbiError, "status" | "detail" | "requestId" | "code" | "fieldErrors" | "retryAfterSeconds">> = {}) {
    super(message);
    this.name = "NbiError";
    this.kind = kind;
    this.status = extra.status ?? null;
    this.detail = extra.detail ?? null;
    this.requestId = extra.requestId ?? null;
    this.code = extra.code ?? null;
    this.fieldErrors = extra.fieldErrors ?? null;
    this.retryAfterSeconds = extra.retryAfterSeconds ?? null;
  }
}

export function isNbiError(e: unknown): e is NbiError {
  return e instanceof NbiError;
}

// ─── Where requests go ───────────────────────────────────────────────────────

export type OriginOptions = {
  /** NBI_PLATFORM_BASE_URL. */
  override?: string;
  /** NODE_ENV. */
  nodeEnv?: string;
  /** NBI_ALLOW_PROD_FROM_DEV === "true". */
  allowProdFromDev?: boolean;
  /** RENDER === "true" (the hosted server) or NBI_ALLOW_REAL_HOSTS === "true".
   *  Without it neither real Now Book It host is used. */
  allowRealHosts?: boolean;
};

export function originOptionsFromEnv(): Required<OriginOptions> {
  return {
    override: process.env.NBI_PLATFORM_BASE_URL ?? "",
    nodeEnv: process.env.NODE_ENV ?? "",
    allowProdFromDev: process.env.NBI_ALLOW_PROD_FROM_DEV === "true",
    allowRealHosts: process.env.RENDER === "true" || process.env.NBI_ALLOW_REAL_HOSTS === "true",
  };
}

export const REAL_HOSTS_REFUSED_MESSAGE =
  "This copy of VenueFlow isn't allowed to contact Now Book It. Only the live VenueFlow server can. (For a local test copy of Now Book It, set NBI_PLATFORM_BASE_URL.)";

/** The origin requests go to, or an NbiError("config") when not allowed. */
export function resolveNbiOrigin(env: NbiEnv, opts: OriginOptions = originOptionsFromEnv()): { origin: string; local: boolean } {
  const override = (opts.override ?? "").trim();
  if (override) {
    let u: URL;
    try { u = new URL(override); } catch {
      throw new NbiError("config", "NBI_PLATFORM_BASE_URL is not a valid address.");
    }
    const pathOk = u.pathname === "/" || u.pathname === "";
    if (!(u.protocol === "http:" || u.protocol === "https:") || !LOCAL_HOSTS.has(u.hostname) || !pathOk || u.search || u.hash || u.username || u.password) {
      throw new NbiError("config", "NBI_PLATFORM_BASE_URL may only point at this computer (for example http://127.0.0.1:5491), for a local test copy of Now Book It.");
    }
    return { origin: u.origin, local: true };
  }
  if (env !== "production" && env !== "uat") throw new NbiError("config", "Unknown Now Book It system.");
  if (!opts.allowRealHosts) throw new NbiError("config", REAL_HOSTS_REFUSED_MESSAGE);
  if (env === "production" && opts.nodeEnv !== "production" && !opts.allowProdFromDev) {
    throw new NbiError("config", "The live Now Book It system can only be used from the live VenueFlow server. Use Now Book It's test system, or a local test copy.");
  }
  return { origin: NBI_ORIGINS[env], local: false };
}

/** True only for the two real platform hosts and this computer. */
export function isAllowedNbiUrl(url: string): boolean {
  try {
    const u = new URL(url);
    if (REAL_HOSTS.has(u.hostname)) return u.protocol === "https:";
    return LOCAL_HOSTS.has(u.hostname);
  } catch {
    return false;
  }
}

// ─── Pacing ──────────────────────────────────────────────────────────────────

/** A token bucket that refills continuously. */
export class TokenBucket {
  private tokens: number;
  private last: number;
  private blockedUntil = 0;
  constructor(private readonly capacity: number, private readonly perMinute: number, private readonly now: () => number = Date.now) {
    this.tokens = capacity;
    this.last = now();
  }
  private refill() {
    const t = this.now();
    this.tokens = Math.min(this.capacity, this.tokens + ((t - this.last) * this.perMinute) / 60_000);
    this.last = t;
  }
  /** Milliseconds until a request may go, without taking a token. */
  waitMs(): number {
    this.refill();
    const blocked = Math.max(0, this.blockedUntil - this.now());
    const forToken = this.tokens >= 1 ? 0 : ((1 - this.tokens) * 60_000) / this.perMinute;
    return Math.ceil(Math.max(blocked, forToken));
  }
  take() {
    this.refill();
    this.tokens -= 1;
  }
  /** Nothing goes before this time (a 429's Retry-After). */
  blockUntil(at: number) {
    this.blockedUntil = Math.max(this.blockedUntil, at);
  }
}

/**
 * Per-key and overall pacing. Now Book It allows 60 requests a minute per key
 * and a further unpublished limit per source address shared by every key, so
 * VenueFlow stays well under: at most 40 a minute per key (a burst of 10, then
 * 30 a minute) and 70 a minute across all venues (a burst of 20, then 50).
 */
export class NbiRateLimiter {
  private readonly perKey = new Map<string, TokenBucket>();
  private readonly global: TokenBucket;
  constructor(
    private readonly opts: { perKeyBurst?: number; perKeyPerMinute?: number; globalBurst?: number; globalPerMinute?: number; maxWaitMs?: number; now?: () => number; sleep?: (ms: number) => Promise<void> } = {},
  ) {
    this.global = new TokenBucket(opts.globalBurst ?? 20, opts.globalPerMinute ?? 50, opts.now);
  }
  private bucket(keyId: string): TokenBucket {
    let b = this.perKey.get(keyId);
    if (!b) {
      b = new TokenBucket(this.opts.perKeyBurst ?? 10, this.opts.perKeyPerMinute ?? 30, this.opts.now);
      this.perKey.set(keyId, b);
    }
    return b;
  }
  /** Wait for a slot, or throw rate_limited when the wait would be too long. */
  async acquire(keyId: string): Promise<void> {
    const sleep = this.opts.sleep ?? ((ms: number) => new Promise<void>(r => setTimeout(r, ms)));
    const maxWait = this.opts.maxWaitMs ?? 20_000;
    for (;;) {
      const k = this.bucket(keyId);
      const wait = Math.max(k.waitMs(), this.global.waitMs());
      if (wait <= 0) {
        k.take();
        this.global.take();
        return;
      }
      if (wait > maxWait) {
        throw new NbiError("rate_limited", "VenueFlow is pacing its requests to Now Book It. Try again shortly.", { retryAfterSeconds: Math.ceil(wait / 1000) });
      }
      await sleep(wait);
    }
  }
  /** Honour a 429: hold this key until Retry-After has passed. */
  holdKey(keyId: string, seconds: number) {
    this.bucket(keyId).blockUntil((this.opts.now ?? Date.now)() + seconds * 1000);
  }
}

export const defaultNbiLimiter = new NbiRateLimiter();

// ─── The client ──────────────────────────────────────────────────────────────

export type NbiTransport = (url: string, init: RequestInit) => Promise<Response>;

export type PlatformClientOptions = {
  env: NbiEnv;
  venueId: string;
  apiKey: string;
  /** Defaults to global fetch. Tests pass the fake's in-process transport. */
  transport?: NbiTransport;
  timeoutMs?: number;
  /** null turns pacing off (tests only). */
  limiter?: NbiRateLimiter | null;
  /** A 429 asking to wait at most this long is retried once. */
  maxRetryAfterSeconds?: number;
  sleep?: (ms: number) => Promise<void>;
  origin?: OriginOptions;
  /** Refuse anything but GET (Preview only). */
  readOnly?: boolean;
};

/** NBI_WRITES_DISABLED=true: this server never changes anything in Now Book
 *  It, whatever the owner's setting (a kill switch for whoever runs it). */
export function nbiWritesDisabled(): boolean {
  return process.env.NBI_WRITES_DISABLED === "true";
}
export const WRITES_PAUSED_MESSAGE = "Sending to Now Book It is paused on this VenueFlow server.";

type Api = "reservations" | "comms";

function keyFingerprint(apiKey: string): string {
  return createHash("sha256").update(apiKey).digest("hex").slice(0, 16);
}

function scrub(text: string, apiKey: string): string {
  if (!apiKey) return text;
  return text.split(apiKey).join("[key]");
}

function retryAfterSeconds(h: string | null): number | null {
  if (!h) return null;
  const s = Number(h);
  if (Number.isFinite(s) && s >= 0) return Math.ceil(s);
  const at = Date.parse(h);
  if (!Number.isNaN(at)) return Math.max(0, Math.ceil((at - Date.now()) / 1000));
  return null;
}

function stringRecord(v: unknown): Record<string, string[]> | null {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const out: Record<string, string[]> = {};
  for (const [k, msgs] of Object.entries(v as Record<string, unknown>)) {
    if (Array.isArray(msgs)) out[k] = msgs.filter((m): m is string => typeof m === "string");
    else if (typeof msgs === "string") out[k] = [msgs];
  }
  return out;
}

/** Turn a non-2xx answer into an NbiError, from either documented body shape. */
export function errorFromResponse(status: number, bodyText: string, api: Api, retryAfter: string | null, apiKey = ""): NbiError {
  let body: NbiErrorBody | null = null;
  try {
    const parsed = JSON.parse(bodyText);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) body = parsed as NbiErrorBody;
  } catch { /* not JSON */ }
  const detailRaw = typeof body?.detail === "string" ? body.detail : typeof body?.message === "string" ? body.message : null;
  const extra = {
    status,
    detail: detailRaw ? scrub(detailRaw, apiKey).slice(0, 500) : null,
    requestId: typeof body?.requestId === "string" && body.requestId ? body.requestId.slice(0, 100) : null,
    code: typeof body?.code === "string" ? body.code.slice(0, 60) : null,
    fieldErrors: body?.errors ? stringRecord(body.errors) : null,
  };
  const said = extra.detail ? `: ${extra.detail}` : "";
  if (status === 400) return new NbiError("validation", `Now Book It refused the request${said}`, extra);
  if (status === 401) return new NbiError("auth", "Now Book It didn't receive a valid API key.", extra);
  if (status === 403) {
    return api === "comms"
      ? new NbiError("permission", "The API key isn't allowed to do this.", extra)
      : new NbiError("auth", "Now Book It didn't accept the API key for this venue.", extra);
  }
  if (status === 404) return new NbiError("not_found", `Now Book It couldn't find it${said}`, extra);
  if (status === 409) return new NbiError("conflict", `Now Book It couldn't do it${said}`, extra);
  if (status === 501) return new NbiError("not_implemented", `Now Book It doesn't support this yet${said}`, extra);
  if (status === 429) {
    return new NbiError("rate_limited", "Now Book It asked VenueFlow to slow down.", { ...extra, retryAfterSeconds: retryAfterSeconds(retryAfter) });
  }
  if (status >= 500) return new NbiError("server", "Now Book It had a problem on their side.", extra);
  return new NbiError("server", `Unexpected answer from Now Book It (${status}).`, extra);
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const DATE_OR_LOCAL_TIME_RE = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}:\d{2})?$/;

function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
}

export type PlatformClient = ReturnType<typeof createPlatformClient>;

/** A venue ID as Now Book It writes them ("6247"). Never "." or "..", which
 *  would change the path the key is sent to. */
export const NBI_VENUE_ID_RE = /^[A-Za-z0-9_-][A-Za-z0-9._-]{0,99}$/;

export function createPlatformClient(opts: PlatformClientOptions) {
  const apiKey = (opts.apiKey ?? "").trim();
  const venueId = (opts.venueId ?? "").trim();
  if (!apiKey || !/^[\x21-\x7e]+$/.test(apiKey)) throw new NbiError("config", "The API key is missing or has characters a key can't contain.");
  if (!venueId) throw new NbiError("config", "The Now Book It venue ID is missing.");
  if (!NBI_VENUE_ID_RE.test(venueId)) throw new NbiError("config", "The Now Book It venue ID isn't one Now Book It would use.");
  const { origin, local } = resolveNbiOrigin(opts.env, opts.origin ?? originOptionsFromEnv());
  const transport: NbiTransport = opts.transport ?? ((url, init) => fetch(url, init));
  const timeoutMs = opts.timeoutMs ?? 15_000;
  const limiter = opts.limiter === undefined ? defaultNbiLimiter : opts.limiter;
  const maxRetryAfter = opts.maxRetryAfterSeconds ?? 10;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>(r => setTimeout(r, ms)));
  const keyId = keyFingerprint(apiKey);
  const venuePath = `/api/reservations/venue/${encodeURIComponent(venueId)}`;

  function urlFor(api: Api, path: string, query?: Record<string, string | number | boolean | undefined>): string {
    const base = api === "reservations" ? `${origin}${venuePath}${path}` : `${origin}/api/comms${path}`;
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(query ?? {})) if (v !== undefined && v !== "") qs.set(k, String(v));
    const s = qs.toString();
    return s ? `${base}?${s}` : base;
  }

  async function send<T>(api: Api, method: "GET" | "POST" | "PATCH", path: string, opt: { query?: Record<string, string | number | boolean | undefined>; body?: unknown; noBody?: boolean } = {}): Promise<T> {
    const url = urlFor(api, path, opt.query);
    if (!isAllowedNbiUrl(url)) throw new NbiError("config", "That Now Book It address isn't allowed.");
    if (method !== "GET" && (opts.readOnly || nbiWritesDisabled())) {
      throw new NbiError("config", opts.readOnly ? "Preview only: nothing is sent to Now Book It." : WRITES_PAUSED_MESSAGE);
    }
    for (let attempt = 0; ; attempt++) {
      if (limiter) await limiter.acquire(keyId);
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), timeoutMs);
      let res: Response;
      try {
        const headers: Record<string, string> = { Authorization: `Bearer ${apiKey}`, Accept: "application/json" };
        const init: RequestInit = { method, headers, signal: ctrl.signal, redirect: "manual" };
        if (opt.body !== undefined && !opt.noBody) {
          headers["Content-Type"] = "application/json";
          init.body = JSON.stringify(opt.body);
        }
        res = await transport(url, init);
      } catch (e) {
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
        const err = errorFromResponse(429, text, api, res.headers.get("retry-after"), apiKey);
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
      throw errorFromResponse(res.status, text, api, res.headers.get("retry-after"), apiKey);
    }
  }

  function asArray<T>(v: unknown, what: string): T[] {
    if (!Array.isArray(v)) throw new NbiError("server", `Now Book It sent ${what} in a form VenueFlow doesn't recognise.`);
    return v as T[];
  }

  return {
    origin,
    /** True when talking to a local test copy, not Now Book It itself. */
    isLocal: local,
    /** Only reads (Preview only, or writes paused on this server). */
    readOnly: !!opts.readOnly || nbiWritesDisabled(),
    venueId,

    /** GET /venue/{venueId}/availability */
    async getAvailability(q: AvailabilityQuery): Promise<AvailabilityDay[]> {
      if (!DATE_OR_LOCAL_TIME_RE.test(q.startDate) || (q.endDate && !DATE_OR_LOCAL_TIME_RE.test(q.endDate))) {
        throw new NbiError("config", "Dates for Now Book It must be venue-local, like 2026-09-01 or 2026-09-01T18:00:00.");
      }
      if (!Number.isInteger(q.partySize) || q.partySize < 1) throw new NbiError("config", "Party size must be at least 1.");
      const days = await send<unknown>("reservations", "GET", "/availability", {
        query: {
          startDate: q.startDate, endDate: q.endDate, partySize: q.partySize, serviceId: q.serviceId, sectionId: q.sectionId,
          includeDiaryOnlyTables: q.includeDiaryOnlyTables, includeWalkInOnlyTables: q.includeWalkInOnlyTables,
        },
      });
      return asArray<AvailabilityDay>(days, "availability");
    },

    /** GET /venue/{venueId}?startDate&endDate — calendar dates only, at most
     *  14 days counting both ends. No status filter, no pagination. */
    async listReservations(q: { startDate: string; endDate?: string }): Promise<Reservation[]> {
      if (!DATE_RE.test(q.startDate) || (q.endDate && !DATE_RE.test(q.endDate))) {
        throw new NbiError("config", "Listing reservations takes calendar dates only (YYYY-MM-DD).");
      }
      if (q.endDate) {
        const span = daysBetween(q.startDate, q.endDate);
        if (span < 0 || span > 13) throw new NbiError("config", "Now Book It lists at most 14 days at a time.");
      }
      return asArray<Reservation>(await send<unknown>("reservations", "GET", "", { query: { startDate: q.startDate, endDate: q.endDate } }), "reservations");
    },

    /** GET /venue/{venueId}/reservation/{id} */
    getReservation(id: string): Promise<Reservation> {
      return send<Reservation>("reservations", "GET", `/reservation/${encodeURIComponent(id)}`);
    },

    /** POST /venue/{venueId}/reservation — always comms:false and
     *  subscribed:false: Now Book It never messages a function client. */
    createReservation(body: CreateReservationRequest): Promise<Reservation> {
      return send<Reservation>("reservations", "POST", "/reservation", { body: { ...body, comms: false, subscribed: false } });
    },

    /** PATCH /venue/{venueId}/reservation/{id}. After a date change the
     *  answer has a new id and movedFromBookingId. */
    updateReservation(id: string, body: UpdateReservationRequest): Promise<Reservation> {
      const sent = Object.fromEntries(Object.entries(body).filter(([, v]) => v !== undefined));
      if (Object.keys(sent).length === 0) return Promise.reject(new NbiError("config", "Nothing to change."));
      return send<Reservation>("reservations", "PATCH", `/reservation/${encodeURIComponent(id)}`, { body: sent });
    },

    /** POST /venue/{venueId}/reservation/{id}/cancel — no request body. */
    cancelReservation(id: string): Promise<CancelledReservation> {
      return send<CancelledReservation>("reservations", "POST", `/reservation/${encodeURIComponent(id)}/cancel`, { noBody: true });
    },

    /** GET /venue/{venueId}/tags */
    async getTags(): Promise<VenueTag[]> {
      return asArray<VenueTag>(await send<unknown>("reservations", "GET", "/tags"), "tags");
    },

    /** GET /venue/{venueId}/reservation-statuses */
    async getReservationStatuses(): Promise<ReservationStatus[]> {
      return asArray<ReservationStatus>(await send<unknown>("reservations", "GET", "/reservation-statuses"), "statuses");
    },

    /** GET {comms}/webhooks/events — 404 until Now Book It switches webhooks
     *  on for the organisation; 403 when the key lacks the permission. */
    async listWebhookEventTypes(): Promise<WebhookEventsResponse> {
      const r = await send<WebhookEventsResponse>("comms", "GET", "/webhooks/events");
      return { events: Array.isArray(r?.events) ? r.events : [] };
    },
  };
}

export type WebhooksProbe = "on" | "off" | "no_permission" | "unknown";

/** Whether Now Book It has updates (webhooks) switched on for this key,
 *  without creating anything. */
export async function probeWebhooks(client: PlatformClient): Promise<{ state: WebhooksProbe; error?: NbiError }> {
  try {
    await client.listWebhookEventTypes();
    return { state: "on" };
  } catch (e) {
    if (!isNbiError(e)) return { state: "unknown" };
    if (e.status === 404) return { state: "off", error: e };
    if (e.kind === "permission") return { state: "no_permission", error: e };
    return { state: "unknown", error: e };
  }
}
