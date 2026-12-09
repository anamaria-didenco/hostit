/**
 * The /two-step page's endpoints, between a correct password (or team link)
 * and the real session. They only work with the short-lived pending cookie
 * that sign-in sets (server/auth/twoStep.ts), and take JSON only, so another
 * site can't post to them from a form.
 *
 *   GET  /api/auth/two-step          what to show: { stage, account }
 *   POST /api/auth/two-step/setup    a new QR code (first time only)
 *   POST /api/auth/two-step/confirm  { code } first code → session + backup codes
 *   POST /api/auth/two-step/verify   { code } app code or backup code → session
 *   POST /api/auth/two-step/cancel   back to the sign-in page
 */
import type { Express, Request, Response } from "express";
import { expressRateLimit } from "../_core/rateLimit";
import {
  backupCodesLeft, checkCode, clearPending, confirmSetup, getFactor, isOn, issueSession, readPending, startSetup, TwoStepError,
} from "./twoStep";

const EXPIRED = { error: "Your sign-in timed out. Sign in again.", expired: true };

function sendError(res: Response, e: unknown) {
  if (e instanceof TwoStepError) {
    const status = e.code === "locked" ? 429 : e.code === "unavailable" ? 503 : 400;
    res.status(status).json({ error: e.message, code: e.code, ...(e.until ? { until: e.until.toISOString() } : {}) });
    return;
  }
  console.error("[TwoStep] Error:", e instanceof Error ? e.message : e);
  res.status(500).json({ error: "Something went wrong. Try again." });
}

const jsonOnly = (req: Request, res: Response) => {
  if (!req.is("application/json")) {
    res.status(415).json({ error: "Send JSON." });
    return false;
  }
  return true;
};

export function registerTwoStepRoutes(app: Express) {
  // Codes are also locked per person after 5 wrong; this slows one address
  // trying many people.
  const limit = expressRateLimit("auth:two-step", 40, 10 * 60_000);

  app.get("/api/auth/two-step", async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    const p = await readPending(req);
    if (!p) { res.status(401).json(EXPIRED); return; }
    try {
      const f = await getFactor(p.subject);
      res.json({
        stage: isOn(f) ? "verify" : "setup",
        account: p.subject.account,
        name: p.session.name,
        required: p.subject.required,
        backupCodesLeft: isOn(f) ? backupCodesLeft(f) : 0,
      });
    } catch (e) { sendError(res, e); }
  });

  app.post("/api/auth/two-step/setup", limit, async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    if (!jsonOnly(req, res)) return;
    const p = await readPending(req);
    if (!p) { res.status(401).json(EXPIRED); return; }
    try {
      // Once a phone is set up, a new one is added from inside VenueFlow
      // (after a code), never from the sign-in page with just a password.
      if (isOn(await getFactor(p.subject))) { res.status(409).json({ error: "Two-step sign-in is already set up. Enter the code from your app.", code: "already_on" }); return; }
      const s = await startSetup(p.subject);
      res.json({ secret: s.secret, otpauthUrl: s.otpauthUrl, qrSvg: s.qrSvg, account: s.account });
    } catch (e) { sendError(res, e); }
  });

  app.post("/api/auth/two-step/confirm", limit, async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    if (!jsonOnly(req, res)) return;
    const p = await readPending(req);
    if (!p) { res.status(401).json(EXPIRED); return; }
    try {
      if (isOn(await getFactor(p.subject))) { res.status(409).json({ error: "Two-step sign-in is already set up. Enter the code from your app.", code: "already_on" }); return; }
      const { backupCodes } = await confirmSetup(p.subject, req.body?.code);
      await issueSession(req, res, p.session, p.expiresInMs, true);
      res.json({ success: true, backupCodes });
    } catch (e) { sendError(res, e); }
  });

  app.post("/api/auth/two-step/verify", limit, async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    if (!jsonOnly(req, res)) return;
    const p = await readPending(req);
    if (!p) { res.status(401).json(EXPIRED); return; }
    try {
      const r = await checkCode(p.subject, req.body?.code);
      await issueSession(req, res, p.session, p.expiresInMs, true);
      res.json({ success: true, usedBackupCode: r.usedBackupCode, backupCodesLeft: r.backupCodesLeft });
    } catch (e) { sendError(res, e); }
  });

  app.post("/api/auth/two-step/cancel", (req, res) => {
    clearPending(req, res);
    res.json({ success: true });
  });
}
