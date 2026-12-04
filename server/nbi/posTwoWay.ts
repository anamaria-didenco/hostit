/**
 * Two-way for the POS connection (the Function Tracker way): a booking moved
 * in Now Book It moves the event in VenueFlow.
 *
 * - Now Book It calls https://<app>/api/nbi/pos-hook/<token> when a booking
 *   changes (BOOKING_UPDATED). The token is unguessable and per owner; its
 *   hash finds the owner. Booking calls aren't signed, so the call is only a
 *   nudge: VenueFlow reads the booking back from Now Book It itself and never
 *   trusts what the call says.
 * - As a safety net (a call can be lost, or Now Book It may not call at all),
 *   VenueFlow asks every 10 minutes for bookings changed since it last asked.
 * - What is taken from Now Book It: the day, start time, length and number of
 *   guests. VenueFlow changes the event to match, writes a note on the event
 *   and alerts the owner. A booking cancelled in Now Book It only raises an
 *   alert: the event is never cancelled from there. Tables moved in Now Book
 *   It are kept (not put back) until the event's own tables change.
 */
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import express, { type Express, type Request, type Response } from "express";
import { and, eq, inArray, isNotNull } from "drizzle-orm";
import { getDb } from "../db";
import { bookings, communications, nbiConnections, nbiLinks, type NbiConnection, type NbiLink } from "../../drizzle/schema";
import { zonedWallTimeToDate } from "@shared/eventDate";
import { publicBaseUrl } from "../publicUrl";
import { open, seal } from "./secretBox";
import { connectionKind, getConnectionRow, nbiConnectionKey, posClientFor, readApiKey, saveConnection } from "./connection";
import { dayLabel, timeLabel } from "./plan";
import { durationLabel, hashPosFields, type PosStatusMap } from "./posPlan";
import { posSentOf, type PosStoredSent } from "./posReconcile";
import type { PosBooking } from "./posTypes";
import type { PosClient } from "./posClient";
import type { SyncLine } from "./syncLog";
import { eventName, NBI_ALERT_KINDS, raiseNbiAlert } from "./alerts";

export const POS_HOOK_PATH = "/api/nbi/pos-hook";
export const POLL_EVERY_MS = 10 * 60_000;

// ─── The address Now Book It calls ───────────────────────────────────────────

export function hookHash(token: string): string {
  return createHash("sha256").update(`nbi-pos-hook:${token}`).digest("hex");
}
const hookContext = (ownerId: number) => `nbi-pos-hook:owner:${ownerId}`;
/** Sent to Now Book It as securityToken; it comes back as verify_token. */
export function verifyTokenFor(token: string): string {
  return createHash("sha256").update(`nbi-pos-verify:${token}`).digest("hex").slice(0, 32);
}

/** The owner's token, made once and kept (sealed). */
export async function hookTokenFor(row: NbiConnection): Promise<string> {
  if (row.posHookTokenEnc) {
    const o = open(row.posHookTokenEnc, hookContext(row.ownerId));
    if (o.ok && row.posHookTokenHash === hookHash(o.value)) return o.value;
  }
  const token = randomBytes(24).toString("base64url");
  await saveConnection(row.ownerId, { posHookTokenEnc: seal(token, hookContext(row.ownerId)), posHookTokenHash: hookHash(token) });
  return token;
}

export function hookUrl(token: string, base = publicBaseUrl()): string | null {
  const b = base.replace(/\/+$/, "");
  return /^https:\/\/[^/\s]+$/.test(b) ? `${b}${POS_HOOK_PATH}/${token}` : null;
}

export const HOOK_ON_MESSAGE = "Now Book It tells VenueFlow straight away when a booking is moved there, and VenueFlow moves the event to match. VenueFlow also checks every 10 minutes.";
export const HOOK_OFF_MESSAGE = "VenueFlow checks Now Book It every 10 minutes for bookings moved there, and moves the event to match.";

/** Ask Now Book It to call VenueFlow when a booking changes (sending for
 *  real only). Polling covers whatever this can't. */
export async function ensurePosWebhook(ownerId: number, client?: PosClient): Promise<"on" | "off" | "unknown"> {
  const row = await getConnectionRow(ownerId);
  if (!row || connectionKind(row) !== "pos" || row.mode !== "live" || row.status !== "ok") return "off";
  const token = await hookTokenFor(row);
  const url = hookUrl(token);
  let state: "on" | "off" | "unknown" = "off";
  if (url) {
    try {
      let c = client;
      if (!c) {
        const { key } = await readApiKey(row);
        if (!key) return "off";
        c = posClientFor(row, key);
      }
      const existing = (await c.listWebhooks()).find(w => w.event === "BOOKING_UPDATED");
      if (existing?.webhookUrl !== url) await c.subscribe("BOOKING_UPDATED", url, verifyTokenFor(token), !!existing);
      state = "on";
    } catch (e) {
      console.warn(`[nbi] couldn't ask Now Book It to call VenueFlow for owner ${ownerId} (polling instead): ${(e as Error)?.message ?? e}`);
      state = "unknown";
    }
  }
  await saveConnection(ownerId, { webhooksStatus: state });
  return state;
}

/** Owners' calls this minute, so a flood can't run up Now Book It reads. */
const calls = new Map<number, { minute: number; n: number }>();
const MAX_CALLS_PER_MINUTE = 120;
function tooMany(ownerId: number): boolean {
  const minute = Math.floor(Date.now() / 60_000);
  const c = calls.get(ownerId);
  if (!c || c.minute !== minute) { calls.set(ownerId, { minute, n: 1 }); return false; }
  c.n++;
  return c.n > MAX_CALLS_PER_MINUTE;
}

async function connectionForToken(token: string | undefined): Promise<NbiConnection | null> {
  if (!token || token.length < 16 || token.length > 100 || !/^[A-Za-z0-9_-]+$/.test(token)) return null;
  const db = await getDb();
  if (!db) return null;
  const [row] = await db.select().from(nbiConnections).where(eq(nbiConnections.posHookTokenHash, hookHash(token))).limit(1);
  return row && connectionKind(row) === "pos" ? row : null;
}

function sameText(a: string, b: string): boolean {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/** What happens when Now Book It calls. `pull` is the event's run (tests
 *  pass their own). */
export function posHookHandlers(pull: (ownerId: number, bookingId: number) => Promise<unknown>) {
  /** Now Book It checks the address first: answer its challenge. */
  async function challenge(req: Request, res: Response) {
    const token = req.params.token;
    const row = await connectionForToken(token);
    if (!row) { res.status(404).type("text/plain").send("Not found"); return; }
    const c = typeof req.query.challenge === "string" ? req.query.challenge : "";
    const v = typeof req.query.verify_token === "string" ? req.query.verify_token : "";
    if (!c || c.length > 200 || !/^[\x21-\x7e]+$/.test(c) || (v && !sameText(v, verifyTokenFor(token)))) { res.status(400).type("text/plain").send("Bad request"); return; }
    res.status(200).type("text/plain").send(c);
  }
  /** A booking changed: read it back from Now Book It, never from the call. */
  async function event(req: Request, res: Response) {
    const row = await connectionForToken(req.params.token);
    if (!row) { res.status(404).json({ ok: false }); return; }
    const body = (req.body ?? {}) as { eventType?: unknown; data?: { bookingId?: unknown } };
    const id = typeof body.data?.bookingId === "string" || typeof body.data?.bookingId === "number" ? String(body.data!.bookingId).slice(0, 150) : null;
    res.status(200).json({ ok: true });
    if (!id || row.mode !== "live" || tooMany(row.ownerId)) return;
    if (body.eventType !== "BOOKING_UPDATED" && body.eventType !== "BOOKING_CREATED") return;
    try {
      const db = (await getDb())!;
      const key = nbiConnectionKey(row);
      const [link] = await db.select({ bookingId: nbiLinks.bookingId }).from(nbiLinks).where(and(
        eq(nbiLinks.ownerId, row.ownerId), eq(nbiLinks.nbiReservationId, id), eq(nbiLinks.state, "live"), key ? eq(nbiLinks.connectionKey, key) : undefined,
      )).limit(1);
      if (link) await pull(row.ownerId, link.bookingId);
    } catch (err) {
      console.error(`[nbi] a Now Book It update for owner ${row.ownerId} failed (non-fatal; the 10-minute check catches it):`, err);
    }
  }
  return { challenge, event };
}

export function registerPosHook(app: Express, pull: (ownerId: number, bookingId: number) => Promise<unknown>): void {
  const h = posHookHandlers(pull);
  app.get(`${POS_HOOK_PATH}/:token`, (req, res) => { void h.challenge(req, res); });
  app.post(`${POS_HOOK_PATH}/:token`, express.json({ limit: "32kb" }), (req, res) => { void h.event(req, res); });
}

// ─── Reading a booking back and following it ─────────────────────────────────

type Seen = { date: string; startTime: string; durationMinutes: number; partySize: number; tables: string[]; tableNames: string[]; status: string | null; cancelled: boolean };

export function seenOf(b: PosBooking, map: PosStatusMap): Seen | null {
  const m = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}):(\d{2})/.exec(b.bookingTime ?? "");
  if (!m) return null;
  const status = b.status?.name ?? null;
  const cancelled = (b.status?.statusType ?? "").toLowerCase() === "cancelled"
    || /cancel/i.test(b.status?.code ?? "")
    || (!!status && !!map.cancelled && status.toLowerCase() === map.cancelled.toLowerCase());
  const tables = (b.tables ?? []).filter(t => t?.tableId);
  return {
    date: m[1], startTime: `${m[2]}:${m[3]}:00`,
    durationMinutes: typeof b.duration === "number" && b.duration > 0 ? b.duration : 0,
    partySize: typeof b.people === "number" ? b.people : 0,
    tables: tables.map(t => t.tableId!), tableNames: tables.map(t => t.tableName ?? t.tableId!),
    status, cancelled,
  };
}

function when(date: string, startTime: string): string {
  return `${dayLabel(date)} ${timeLabel(startTime)}`;
}

/**
 * Read the event's booking back from Now Book It and, when it was moved
 * there, change the event to match. Called inside the event's run (its lock
 * held), before the plan is worked out. Lines are added to `lines`. Returns
 * the link whose booking was followed (the event was changed), else null.
 */
export async function followNbi(args: {
  ownerId: number; bookingId: number; client: PosClient; connectionKey: string; tz: string; statusMap: PosStatusMap; lines: SyncLine[];
}): Promise<number | null> {
  const { ownerId, bookingId, client, tz, lines } = args;
  const db = (await getDb())!;
  const links = await db.select().from(nbiLinks).where(and(eq(nbiLinks.ownerId, ownerId), eq(nbiLinks.bookingId, bookingId), eq(nbiLinks.connectionKey, args.connectionKey), eq(nbiLinks.linkKey, "event"), eq(nbiLinks.state, "live"), isNotNull(nbiLinks.nbiReservationId)));
  const link = links.sort((a, b) => b.id - a.id)[0];
  const sent = link ? posSentOf(link) : null;
  if (!link || !sent) return null;
  const r = await client.getBooking(link.nbiReservationId!);
  const seen = seenOf(r, args.statusMap);
  if (!seen) return null;
  const [ev] = await db.select({ status: bookings.status, firstName: bookings.firstName, eventDate: bookings.eventDate, finalGuestCount: bookings.finalGuestCount })
    .from(bookings).where(and(eq(bookings.id, bookingId), eq(bookings.ownerId, ownerId))).limit(1);
  const who = eventName(ev?.firstName);
  const observed = { status: seen.status, bookingDateTime: r.bookingTime ?? null, partySize: seen.partySize, durationMinutes: seen.durationMinutes, tableIds: seen.tables, at: new Date().toISOString() };

  // Cancelled in Now Book It: the owner decides; the event is left alone.
  if (seen.cancelled && sent.status !== args.statusMap.cancelled) {
    if (link.driftNote !== CANCELLED_NOTE) {
      await db.update(nbiLinks).set({ driftNote: CANCELLED_NOTE, observed, updatedAt: new Date() }).where(eq(nbiLinks.id, link.id));
      lines.push({ action: "check", outcome: "info", linkId: link.id, summary: "Cancelled in Now Book It. The event in VenueFlow wasn't changed" });
      await raiseNbiAlert(ownerId, {
        kind: NBI_ALERT_KINDS.changed,
        title: `${who}'s booking was cancelled in Now Book It`,
        body: `Someone cancelled ${who}'s booking (${when(sent.date, sent.startTime)}) in Now Book It. VenueFlow hasn't cancelled the event.\n\nWhat to do: if the function isn't going ahead, cancel the event in VenueFlow. If it is, open the event and press "Send now" to put the booking back in Now Book It.`,
        bookingId, dedupe: [bookingId, link.nbiReservationId, "pos_cancelled"],
      });
    }
    return null;
  }

  const moved = seen.date !== sent.date || seen.startTime !== sent.startTime;
  const longer = seen.durationMinutes > 0 && seen.durationMinutes !== sent.durationMinutes;
  const guests = seen.partySize > 0 && seen.partySize !== sent.partySize;
  const tablesMoved = seen.tables.length > 0 && [...seen.tables].sort().join(",") !== [...sent.tables].sort().join(",");
  if (!moved && !longer && !guests) {
    if (tablesMoved) {
      // Kept as Now Book It has them (not put back), until the event's own
      // tables change.
      const next: PosStoredSent = { ...sent, tables: seen.tables, tableNames: seen.tableNames };
      await db.update(nbiLinks).set({ sent: next, sentHash: link.sentHash === hashPosFields(sent) ? hashPosFields(next) : link.sentHash, observed, updatedAt: new Date() }).where(eq(nbiLinks.id, link.id));
    }
    return null;
  }
  if (!ev || ev.status === "cancelled" || ev.status === "finished") return null;

  const [y, mo, d] = seen.date.split("-").map(Number);
  const [h, mi] = seen.startTime.split(":").map(Number);
  const start = zonedWallTimeToDate(y, mo, d, h, mi, tz);
  const length = seen.durationMinutes > 0 ? seen.durationMinutes : sent.durationMinutes;
  const patch: Partial<typeof bookings.$inferInsert> = {};
  if (moved || longer) {
    patch.eventDate = start;
    patch.eventEndDate = new Date(start.getTime() + length * 60_000);
  }
  if (guests) {
    if ((ev.finalGuestCount ?? 0) > 0) patch.finalGuestCount = seen.partySize; else patch.guestCount = seen.partySize;
  }
  const words = [
    moved ? `${when(sent.date, sent.startTime)} → ${when(seen.date, seen.startTime)}` : null,
    longer ? `length ${durationLabel(sent.durationMinutes)} → ${durationLabel(seen.durationMinutes)}` : null,
    guests ? `guests ${sent.partySize} → ${seen.partySize}` : null,
  ].filter(Boolean).join("; ");
  const next: PosStoredSent = {
    ...sent, date: seen.date, startTime: seen.startTime, durationMinutes: length, partySize: guests ? seen.partySize : sent.partySize,
    ...(seen.tables.length ? { tables: seen.tables, tableNames: seen.tableNames } : {}),
  };
  await db.transaction(async (tx) => {
    await tx.update(bookings).set(patch).where(and(eq(bookings.id, bookingId), eq(bookings.ownerId, ownerId)));
    // What was sent is now what Now Book It has: nothing is put back.
    await tx.update(nbiLinks).set({ sent: next, sentHash: hashPosFields(next), driftNote: null, observed, updatedAt: new Date() }).where(eq(nbiLinks.id, link.id));
    await tx.insert(communications).values({
      ownerId, bookingId, type: "note", direction: "internal", subject: "Changed in Now Book It",
      body: `The booking was changed in Now Book It (${words}). VenueFlow changed the event to match.`,
      createdAt: Date.now(),
    });
  });
  lines.push({ action: "check", outcome: "info", linkId: link.id, summary: `Changed in Now Book It (${words}); the event was changed to match` });
  await raiseNbiAlert(ownerId, {
    kind: NBI_ALERT_KINDS.changed,
    title: `${who}'s function was ${moved ? "moved" : "changed"} in Now Book It`,
    body: `${words}.\n\nVenueFlow changed the event to match. Check its run sheet, staff and anything already sent to the client.`,
    bookingId, dedupe: [bookingId, link.nbiReservationId, seen.date, seen.startTime, seen.durationMinutes, seen.partySize],
  });
  return link.id;
}

export const CANCELLED_NOTE = "Cancelled in Now Book It.";

// ─── The 10-minute check ─────────────────────────────────────────────────────

/** Whether a pull really read the booking back: not when another server held
 *  the event, the read failed, or the key was refused. */
export function pullWorked(r: unknown): boolean {
  if (!r || typeof r !== "object") return true;
  const x = r as { outcome?: string; busy?: boolean; pullFailed?: boolean };
  return !(x.pullFailed || x.outcome === "paused" || (x.outcome === "retry" && x.busy));
}

/** Bookings changed in Now Book It since the last check, for every owner on
 *  the POS connection sending for real. `pull` runs one event. The check
 *  only moves on once every changed booking was read back, so one that
 *  couldn't be is asked about again next time. */
export async function pollPosChanges(pull: (ownerId: number, bookingId: number) => Promise<unknown>, now = new Date()): Promise<number> {
  const db = await getDb();
  if (!db) return 0;
  const conns = await db.select().from(nbiConnections).where(and(eq(nbiConnections.kind, "pos"), eq(nbiConnections.mode, "live"), eq(nbiConnections.status, "ok")));
  let pulled = 0;
  for (const row of conns) {
    try {
      const { key } = await readApiKey(row);
      if (!key) continue;
      const client = posClientFor(row, key, { readOnly: true });
      // A little overlap, and never more than a day back.
      const last = row.posPolledAt ? new Date(row.posPolledAt).getTime() : now.getTime() - 30 * 60_000;
      const from = new Date(Math.max(last - 2 * 60_000, now.getTime() - 86_400_000));
      const changed = await client.listBookings({ updatedFromUtc: from.toISOString(), updatedToUtc: now.toISOString() });
      const ids = [...new Set(changed.map(b => (b.bookingId ? String(b.bookingId) : "")).filter(Boolean))];
      const key2 = nbiConnectionKey(row);
      const links: Pick<NbiLink, "bookingId">[] = ids.length && key2 ? await db.selectDistinct({ bookingId: nbiLinks.bookingId }).from(nbiLinks).where(and(
        eq(nbiLinks.ownerId, row.ownerId), eq(nbiLinks.connectionKey, key2), eq(nbiLinks.state, "live"), inArray(nbiLinks.nbiReservationId, ids),
      )) : [];
      let all = true;
      for (const l of links) {
        try {
          if (!pullWorked(await pull(row.ownerId, l.bookingId))) all = false;
        } catch (err) {
          all = false;
          console.error(`[nbi] couldn't follow event ${l.bookingId}'s booking for owner ${row.ownerId} (tried again at the next check):`, err);
        }
        pulled++;
      }
      if (all) await db.update(nbiConnections).set({ posPolledAt: now }).where(eq(nbiConnections.id, row.id));
    } catch (err) {
      console.error(`[nbi] the 10-minute Now Book It check for owner ${row.ownerId} failed (non-fatal):`, err);
    }
  }
  return pulled;
}
