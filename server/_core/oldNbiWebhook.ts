/**
 * The older Now Book It connection's inbound webhook
 * (/api/webhook/nowbookit/<secret>) is switched off. It used to import
 * bookings made in Now Book It's diary into VenueFlow; the new connection
 * (server/nbi) doesn't need it. Any call now gets 410 Gone and changes
 * nothing. The address (which held the venue's old secret) and the body are
 * never read or logged.
 */
import type { Express, Request, Response } from "express";

export const OLD_NBI_WEBHOOK_PATHS = ["/api/webhook/nowbookit", "/api/webhook/nowbookit/*"];
export const OLD_NBI_WEBHOOK_GONE = "This Now Book It link is switched off. VenueFlow no longer takes bookings from Now Book It this way.";

/** At most one log line per this long, however often Now Book It calls. */
const LOG_EVERY_MS = 60 * 60 * 1000;
let lastLoggedAt = 0;

export function oldNbiWebhookGone(_req: Request, res: Response): void {
  const now = Date.now();
  if (now - lastLoggedAt >= LOG_EVERY_MS) {
    lastLoggedAt = now;
    console.warn("[NBI] A call to the old Now Book It webhook was refused (410 Gone): that connection is switched off.");
  }
  res.status(410).json({ ok: false, error: "gone", message: OLD_NBI_WEBHOOK_GONE });
}

/** Mount before the body parsers: the body is never needed. */
export function registerOldNbiWebhookGone(app: Express): void {
  app.all(OLD_NBI_WEBHOOK_PATHS, oldNbiWebhookGone);
}
