/**
 * A fake of Now Book It's older POS API (the one Function Tracker uses), in
 * memory, for tests and local try-outs. It follows the published IPOS
 * Partner API closely enough to exercise VenueFlow: X-API-KEY keys (401, and
 * 400 "No Venue Subscribed to your App."), booking statuses, free tables by
 * area for a time and length, create / update / status / get / list, and a
 * table that is already taken refusing a create.
 *
 *  - in process: `createFakePos().fetch` is a fetch-compatible transport;
 *  - over HTTP on this computer: `pnpm exec tsx server/nbi/testing/fakePosServer.ts`
 *    (port 5493), and point NBI_POS_BASE_URL at it.
 *
 * All data is invented. It never contacts anything.
 */
import http from "node:http";
import { zonedWallTimeToDate } from "@shared/eventDate";
import type { PosBooking, PosBookingRequest, PosStatus } from "../posTypes";

export const DEMO_POS_KEY = "test_key_pos_demo_venue_e5f6";
export const DEMO_POS_KEY_UNLINKED = "test_key_pos_unlinked_g7h8";
/** A key for a second, different venue (its own areas and tables). */
export const DEMO_POS_KEY_OTHER_VENUE = "test_key_pos_other_venue_j9k0";

export interface FakePosTable { id: string; name: string; capacity: number; walkinOnly?: boolean }
export interface FakePosSection { id: string; name: string; tables: FakePosTable[] }

export interface FakePosBooking {
  bookingId: string;
  externalId: string | null;
  /** Venue-local "yyyy-MM-dd HH:mm". */
  time: string;
  duration: number;
  people: number;
  sectionId: string | null;
  tables: string[];
  status: string;
  notes: string | null;
  customer: PosBookingRequest["customer"] | null;
  links: { linkName: string; linkURL: string }[];
  method: string;
  lastModified: string;
}

export interface FakePosRequest { method: string; path: string; body: unknown; at: string }

export type FakePosOptions = { timezone?: string; now?: () => Date; key?: string; sections?: FakePosSection[]; locationId?: string };

export function demoPosSections(): FakePosSection[] {
  return [
    { id: "sec_restaurant", name: "Restaurant", tables: [
      { id: "tbl_r1", name: "R1", capacity: 4 }, { id: "tbl_r2", name: "R2", capacity: 4 },
      { id: "tbl_r3", name: "R3", capacity: 6 }, { id: "tbl_r4", name: "R4", capacity: 8 },
    ] },
    { id: "sec_saletta", name: "La Saletta", tables: [
      { id: "tbl_s1", name: "S1", capacity: 10 }, { id: "tbl_s2", name: "S2", capacity: 10 },
    ] },
    { id: "sec_bar", name: "Bar", tables: [
      { id: "tbl_b1", name: "B1", capacity: 2 }, { id: "tbl_b2", name: "B2", capacity: 2 },
      { id: "tbl_bw", name: "BW", capacity: 4, walkinOnly: true },
    ] },
  ];
}

/** The second venue's areas: ids of its own, as Now Book It gives every venue. */
export function otherVenuePosSections(): FakePosSection[] {
  return [
    { id: "sec_other_dining", name: "Dining Room", tables: [
      { id: "tbl_o1", name: "1", capacity: 4 }, { id: "tbl_o2", name: "2", capacity: 4 }, { id: "tbl_o3", name: "3", capacity: 8 },
    ] },
    { id: "sec_other_terrace", name: "Terrace", tables: [{ id: "tbl_ot1", name: "T1", capacity: 6 }] },
  ];
}

export function demoPosStatuses(): PosStatus[] {
  return [
    { statusType: "standard", code: "UNCONFIRMED", name: "Unconfirmed" },
    { statusType: "standard", code: "CONFIRMED", name: "Confirmed" },
    { statusType: "standard", code: "ARRIVED", name: "Arrived" },
    { statusType: "standard", code: "SEATED", name: "Seated" },
    { statusType: "standard", code: "FINISHED", name: "Finished" },
    { statusType: "standard", code: "CANCELLED", name: "Cancelled" },
  ];
}

export type FakePos = ReturnType<typeof createFakePos>;

export function createFakePos(opts: FakePosOptions = {}) {
  const tz = opts.timezone ?? "Pacific/Auckland";
  const now = opts.now ?? (() => new Date());
  const sections = opts.sections ?? demoPosSections();
  const venueKey = opts.key ?? DEMO_POS_KEY;
  const locationId = opts.locationId ?? "LOC-FAKE";
  const statuses = demoPosStatuses();
  const bookings = new Map<string, FakePosBooking>();
  const requests: FakePosRequest[] = [];
  let seq = 5000;
  /** Faults for the next matching request (POST unless `method` says). */
  const faults: { path: string; method?: string; kind: "500_after_save" | "500" | "refuse"; message?: string }[] = [];
  /** Webhook subscriptions by event. */
  const webhooks = new Map<string, { webhookUrl: string; securityToken: string | null }>();

  function instantOf(local: string): number {
    const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})/.exec(local);
    if (!m) return NaN;
    return zonedWallTimeToDate(+m[1], +m[2], +m[3], +m[4], +m[5], tz).getTime();
  }
  function overlaps(b: FakePosBooking, from: number, to: number): boolean {
    if (b.status === "Cancelled") return false;
    const s = instantOf(b.time);
    return s < to && s + b.duration * 60_000 > from;
  }
  function takenTables(from: number, to: number, except?: string): Set<string> {
    const out = new Set<string>();
    for (const b of bookings.values()) if (b.bookingId !== except && overlaps(b, from, to)) b.tables.forEach(t => out.add(t));
    return out;
  }
  function view(b: FakePosBooking): PosBooking {
    const tableInfo = b.tables.map(id => {
      const sec = sections.find(s => s.tables.some(t => t.id === id));
      const t = sec?.tables.find(x => x.id === id);
      return { tableId: id, tableName: t?.name ?? id, sectionId: sec?.id ?? null, sectionName: sec?.name ?? null };
    });
    return {
      bookingId: b.bookingId, locationId, method: b.method, bookedAt: b.lastModified,
      bookingTime: b.time.replace(" ", "T") + ":00", duration: b.duration, people: b.people,
      customer: b.customer ?? null, tables: tableInfo, status: { statusType: "standard", code: b.status.toUpperCase(), name: b.status },
      notes: b.notes, lastModifiedDate: b.lastModified,
    };
  }
  const json = (status: number, body: unknown) => new Response(body === undefined ? "" : JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  const text = (status: number, body: string) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

  function takeFault(path: string, method = "POST") {
    const i = faults.findIndex(f => f.path === path && (f.method ?? "POST") === method);
    return i >= 0 ? faults.splice(i, 1)[0] : null;
  }

  function apply(b: FakePosBooking, body: PosBookingRequest): string | null {
    if (body.time !== undefined) {
      if (!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(body.time)) return "Invalid Booking Time passed in the payload.";
      b.time = body.time;
    }
    if (body.numOfPeople !== undefined) b.people = body.numOfPeople;
    if (body.duration !== undefined && body.duration !== null) b.duration = body.duration;
    if (body.sectionId !== undefined) b.sectionId = body.sectionId ?? null;
    if (body.notes !== undefined) b.notes = body.notes ?? null;
    if (body.customer !== undefined) b.customer = body.customer ?? null;
    if (body.links !== undefined) b.links = body.links ?? [];
    if (body.status !== undefined && body.status !== null) {
      const s = statuses.find(x => x.name?.toLowerCase() === String(body.status).toLowerCase());
      if (!s) return `Invalid booking status ${body.status}. Query GET /resources/booking-statuses for valid values.`;
      b.status = s.name!;
    }
    if (body.tables !== undefined && body.tables !== null) {
      for (const id of body.tables) if (!sections.some(s => s.tables.some(t => t.id === id))) return `Unknown table ${id}.`;
      const from = instantOf(b.time);
      const taken = takenTables(from, from + b.duration * 60_000, b.bookingId);
      const clash = body.tables.find(t => taken.has(t));
      if (clash) return `Table ${clash} is already booked at that time.`;
      b.tables = [...body.tables];
    }
    return null;
  }

  async function handle(method: string, url: URL, headers: Headers, rawBody: string): Promise<Response> {
    let body: unknown = undefined;
    if (rawBody) { try { body = JSON.parse(rawBody); } catch { return json(400, { title: "Bad JSON" }); } }
    requests.push({ method, path: url.pathname + url.search, body, at: now().toISOString() });
    const key = headers.get("x-api-key");
    if (!key) return json(401, { title: "Unauthorized" });
    if (key === DEMO_POS_KEY_UNLINKED) return text(400, "No Venue Subscribed to your App.");
    if (key !== venueKey) return json(401, { title: "Unauthorized" });
    const path = url.pathname;
    if (method === "GET" && takeFault(path, "GET")) return json(500, { title: "An error occurred." });

    if (method === "GET" && path === "/Resources/booking-statuses") return json(200, statuses);

    if (method === "GET" && path === "/Bookings/tables") {
      const date = url.searchParams.get("Date") ?? "";
      const duration = Number(url.searchParams.get("Duration") ?? "90");
      const from = /^\d{4}-\d{2}-\d{2}$/.test(date) ? instantOf(`${date} 00:00`) : Date.parse(date);
      if (!Number.isFinite(from)) return text(400, "Invalid Date passed.");
      const taken = takenTables(from, from + duration * 60_000);
      return json(200, sections.map(s => ({
        sectionName: s.name, sectionId: s.id, layoutId: "lay-1", layoutName: "Main",
        tables: s.tables.filter(t => !taken.has(t.id)).map(t => ({
          _id: t.id, name: t.name, capacity: t.capacity, minCapacity: 1, shared: false, online: !t.walkinOnly, walkinOnly: !!t.walkinOnly, sectionId: s.id, sectionName: s.name,
        })),
      })));
    }

    if (method === "GET" && path === "/Bookings") {
      const sd = url.searchParams.get("StartDate"), ed = url.searchParams.get("EndDate");
      const uf = url.searchParams.get("UpdatedFromDate"), ut = url.searchParams.get("UpdatedToDate");
      let list = [...bookings.values()];
      if (sd && ed) list = list.filter(b => { const t = instantOf(b.time); return t >= Date.parse(sd) && t <= Date.parse(ed); });
      else if (uf && ut) list = list.filter(b => b.lastModified >= uf && b.lastModified <= ut);
      else list = [];
      return json(200, { count: list.length, bookings: list.map(view) });
    }

    const one = /^\/Bookings\/([^/]+)$/.exec(path);
    if (method === "GET" && one && one[1] !== "tables" && one[1] !== "schedule") {
      const b = bookings.get(decodeURIComponent(one[1]));
      return b ? json(200, view(b)) : json(404, { title: "Not Found" });
    }

    if (method === "POST" && path === "/Bookings") {
      const req = (body ?? {}) as PosBookingRequest;
      if (!req.numOfPeople || req.numOfPeople < 1) return json(400, { title: "One or more validation errors occurred.", errors: { NumOfPeople: ["The number of guests is required."] } });
      if (!req.time && !req.bookingTimeAsUtc) return text(400, "Invalid Booking Time passed in the payload.");
      const fault = takeFault(path);
      if (fault?.kind === "500") return json(500, { title: "An error occurred." });
      if (fault?.kind === "refuse") return json(200, { isSuccess: false, errorMessage: fault.message ?? "Unable to create new booking." });
      const b: FakePosBooking = {
        bookingId: `pos_${++seq}`, externalId: req.bookingId ?? null, time: "", duration: 90, people: 1, sectionId: null, tables: [],
        status: "Unconfirmed", notes: null, customer: null, links: [], method: "pos", lastModified: now().toISOString(),
      };
      const err = apply(b, req);
      if (err) return json(200, { isSuccess: false, errorMessage: err });
      bookings.set(b.bookingId, b);
      if (fault?.kind === "500_after_save") return json(500, { title: "An error occurred." });
      const tableNames = b.tables.map(id => sections.flatMap(s => s.tables).find(t => t.id === id)?.name ?? id);
      return json(201, { bookingId: b.bookingId, time: b.time, numOfPeople: b.people, bookingStatus: b.status, duration: b.duration, tableNames, serviceId: null, serviceName: null, sectionId: b.sectionId, isSuccess: true, errorMessage: null });
    }

    if (method === "POST" && path === "/Bookings/UpdateBookingAsync") {
      const req = (body ?? {}) as PosBookingRequest;
      const b = req.bookingId ? bookings.get(req.bookingId) : undefined;
      if (!b) return text(500, "An error occurred. Unable to Update booking.");
      if (!req.time && !req.bookingTimeAsUtc) return text(400, "Invalid Booking Time passed in the payload.");
      const fault = takeFault(path);
      if (fault?.kind === "refuse") return json(200, { isSuccess: false, errorMessage: fault.message ?? "Unable to Update booking." });
      const copy = { ...b, tables: [...b.tables] };
      const { bookingId: _ignore, ...rest } = req;
      void _ignore;
      const err = apply(copy, rest);
      if (err) return json(200, { isSuccess: false, errorMessage: err });
      copy.lastModified = now().toISOString();
      bookings.set(b.bookingId, copy);
      return json(201, { bookingId: b.bookingId, time: copy.time, numOfPeople: copy.people, bookingStatus: copy.status, duration: copy.duration, tableNames: copy.tables, isSuccess: true, errorMessage: null });
    }

    const st = /^\/Bookings\/([^/]+)\/updatestatus$/.exec(path);
    if (method === "PATCH" && st) {
      const b = bookings.get(decodeURIComponent(st[1]));
      if (!b) return text(404, `bookingId: ${st[1]} not found`);
      const want = String((body as { status?: unknown })?.status ?? "");
      const s = statuses.find(x => x.name?.toLowerCase() === want.toLowerCase());
      if (!s) return text(400, `Invalid booking status ${want}. Query GET /resources/booking-statuses...`);
      b.status = s.name!;
      b.lastModified = now().toISOString();
      return json(200, { bookingId: b.bookingId, bookingRef: b.bookingId, amountSpent: 0, status: b.status, pax: b.people });
    }

    if (method === "GET" && path === "/Webhooks") {
      return json(200, [...webhooks.entries()].map(([event, w]) => ({ event, webhookUrl: w.webhookUrl, locationId, authenticationEnabled: !!w.securityToken })));
    }
    if (method === "POST" && path === "/Webhooks") {
      const b = (body ?? {}) as { event?: string; webhookUrl?: string; securityToken?: string };
      if (!b.event || !b.webhookUrl || !/^https:\/\//.test(b.webhookUrl)) return text(400, "request does not contain a valid Event and/or webhook Url");
      webhooks.set(b.event, { webhookUrl: b.webhookUrl, securityToken: b.securityToken ?? null });
      return json(200, { event: b.event, webhookUrl: b.webhookUrl, locationId, errorMessage: null });
    }
    const wh = /^\/Webhooks\/([A-Z_]+)$/.exec(path);
    if (method === "PUT" && wh) {
      const b = (body ?? {}) as { webhookUrl?: string; securityToken?: string };
      if (!webhooks.has(wh[1])) return json(404, { title: "Not Found" });
      if (!b.webhookUrl) return text(400, "request does not contain a valid Event and/or webhook Url");
      webhooks.set(wh[1], { webhookUrl: b.webhookUrl, securityToken: b.securityToken ?? null });
      return json(200, { event: wh[1], webhookUrl: b.webhookUrl, locationId, errorMessage: null });
    }

    return json(404, { title: "Not Found" });
  }

  return {
    webhooks,
    /** Staff change a booking in Now Book It's own diary. */
    staffChange(bookingId: string, change: Partial<Pick<FakePosBooking, "time" | "duration" | "people" | "tables" | "status" | "notes">>): FakePosBooking {
      const b = bookings.get(bookingId);
      if (!b) throw new Error(`no booking ${bookingId}`);
      Object.assign(b, change, { lastModified: now().toISOString() });
      return b;
    },
    sections,
    bookings,
    requests,
    faults,
    /** A diner's booking made in Now Book It itself, taking these tables. */
    addDinerBooking(time: string, tables: string[], duration = 120): FakePosBooking {
      const b: FakePosBooking = { bookingId: `pos_${++seq}`, externalId: null, time, duration, people: 2, sectionId: null, tables, status: "Confirmed", notes: null, customer: { firstName: "Diner" }, links: [], method: "online", lastModified: now().toISOString() };
      bookings.set(b.bookingId, b);
      return b;
    },
    /** A fetch-compatible transport that never leaves the process. */
    fetch: async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
      const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
      const method = (init?.method ?? "GET").toUpperCase();
      const headers = new Headers(init?.headers);
      const raw = typeof init?.body === "string" ? init.body : "";
      return handle(method, url, headers, raw);
    },
    handle,
  };
}

/** Serve the fake on this computer (for a browser try-out). */
export function startFakePosServer(fake: FakePos, port: number, host = "127.0.0.1"): Promise<{ url: string; close: () => Promise<void> }> {
  const server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const raw = Buffer.concat(chunks).toString("utf8");
    const url = new URL(req.url ?? "/", `http://${host}:${port}`);
    if (url.pathname === "/__fake/state") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ bookings: [...fake.bookings.values()], requests: fake.requests.slice(-50) }));
      return;
    }
    const headers = new Headers();
    for (const [k, v] of Object.entries(req.headers)) if (typeof v === "string") headers.set(k, v);
    const r = await fake.handle((req.method ?? "GET").toUpperCase(), url, headers, raw);
    res.writeHead(r.status, { "content-type": "application/json" });
    res.end(await r.text());
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => resolve({ url: `http://${host}:${port}`, close: () => new Promise<void>(r => server.close(() => r())) }));
  });
}
