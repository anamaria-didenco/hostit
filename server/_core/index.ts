import "dotenv/config";
import express from "express";
import { createServer } from "http";
import net from "net";
import crypto from "crypto";
import multer from "multer";
import { createExpressMiddleware } from "@trpc/server/adapters/express";
import { registerOAuthRoutes } from "./oauth";
import { handleProposalPdf } from "../proposalPdf";
import { handleBeoPdf, handleBeoPdfPublic, handleBeoPdfStaff, handleBeoBatchPdf } from "../beoPdf";
import { handleXeroConnect, handleXeroCallback } from "../xero";
import { handleXeroWebhook } from "../xeroWebhook";
import { handleFloorPlanPdf } from "../floorPlanPdf";
import { appRouter } from "../routers";
import { createContext } from "./context";
import { logTrpcError } from "./trpcErrorLog";
import { serveStatic, setupVite } from "./vite";
import path from "path";
import fs from "fs";
import { sdk } from "./sdk";
import { upsertUser, pingDb, getUserByOpenId } from "../db";
import { ENV } from "./env";
import { getSessionCookieOptions } from "./cookies";
import { COOKIE_NAME, ONE_YEAR_MS } from "@shared/const";
import { registerOldNbiWebhookGone } from "./oldNbiWebhook";
// Custom migration runner. The stock drizzle migrator runs all journal
// entries in one go and aborts the whole loop on the first error — even
// a benign "object already exists" duplicate. That's catastrophic on a
// DB that was provisioned out-of-band (or where the
// drizzle.__drizzle_migrations tracking table got reset), because the
// very first CREATE TYPE trips and every later migration is silently
// skipped forever. We saw this in prod: a fresh deploy reported
// "Migration skipped (migration 0000_oval_argent...)" on every boot,
// while migrations 39/40 (which added genuinely new columns the BEO
// renderer queries) never applied, breaking the PDF endpoint.
//
// This implementation runs each journal entry's SQL statement-by-
// statement, swallows duplicate-object errors on a per-statement basis,
// then records the migration's hash in drizzle.__drizzle_migrations
// using the same format Drizzle uses, so subsequent boots are no-ops
// and a future return to drizzle's own migrate() would also Just Work.
async function runMigrations() {
  if (!process.env.DATABASE_URL) return;
  const { Pool } = await import('pg');
  const fs = await import('node:fs/promises');
  const path = await import('node:path');
  const crypto = await import('node:crypto');
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  try {
    await pool.query(`CREATE SCHEMA IF NOT EXISTS drizzle`);
    await pool.query(`CREATE TABLE IF NOT EXISTS drizzle.__drizzle_migrations (
      id serial PRIMARY KEY,
      hash text NOT NULL,
      created_at bigint
    )`);
    const journalRaw = await fs.readFile(path.resolve('drizzle/meta/_journal.json'), 'utf8');
    const journal = JSON.parse(journalRaw) as { entries: Array<{ idx: number; tag: string; when: number }> };
    const applied = await pool.query(`SELECT hash FROM drizzle.__drizzle_migrations`);
    const appliedHashes = new Set<string>(applied.rows.map((r: any) => r.hash));
    // 42P07 duplicate_table, 42710 duplicate_object, 42701 duplicate_column
    const benignCodes = new Set(['42P07', '42710', '42701']);
    for (const entry of journal.entries) {
      const sqlPath = path.resolve(`drizzle/${entry.tag}.sql`);
      let sql: string;
      try {
        sql = await fs.readFile(sqlPath, 'utf8');
      } catch {
        console.warn(`[DB] journal references missing SQL file ${entry.tag}.sql — skipping`);
        continue;
      }
      const hash = crypto.createHash('sha256').update(sql).digest('hex');
      if (appliedHashes.has(hash)) continue;
      const statements = sql
        .split('--> statement-breakpoint')
        .map(s => s.trim())
        .filter(Boolean);
      // All or nothing: a migration runs in one transaction, so a failure
      // can't leave the schema half-changed. Each statement gets a savepoint
      // so an "already exists" error (from a DB set up out-of-band) can be
      // skipped without aborting the transaction.
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        for (const stmt of statements) {
          await client.query('SAVEPOINT vf_stmt');
          try {
            await client.query(stmt);
            await client.query('RELEASE SAVEPOINT vf_stmt');
          } catch (err: any) {
            const code = err?.code;
            if (code && benignCodes.has(code)) {
              await client.query('ROLLBACK TO SAVEPOINT vf_stmt');
              await client.query('RELEASE SAVEPOINT vf_stmt');
              console.log(`[DB] ${entry.tag}: object already exists, skipping statement (code ${code})`);
            } else {
              throw Object.assign(new Error(`migration ${entry.tag} failed: ${err?.message}`), { statement: stmt.slice(0, 200), cause: err });
            }
          }
        }
        await client.query(
          `INSERT INTO drizzle.__drizzle_migrations (hash, created_at) VALUES ($1, $2)`,
          [hash, entry.when],
        );
        await client.query('COMMIT');
        console.log(`[DB] applied migration ${entry.tag}`);
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
      } finally {
        client.release();
      }
    }
  } catch (err: any) {
    // Stop here. Later migrations may depend on this one, and serving a
    // half-migrated schema corrupts data quietly. On Render a failed boot
    // fails the deploy and the previous version keeps serving.
    console.error('[DB] migration failed — not starting:', err?.message, err?.statement ?? '');
    throw err;
  } finally {
    await pool.end();
  }
}

function isPortAvailable(port: number): Promise<boolean> {
  return new Promise(resolve => {
    const server = net.createServer();
    server.listen(port, () => {
      server.close(() => resolve(true));
    });
    server.on("error", () => resolve(false));
  });
}

async function findAvailablePort(startPort: number = 3000): Promise<number> {
  for (let port = startPort; port < startPort + 20; port++) {
    if (await isPortAvailable(port)) {
      return port;
    }
  }
  throw new Error(`No available port found starting from ${startPort}`);
}

async function startServer() {
  await runMigrations();
  const app = express();
  // Trust the first proxy hop (Replit's edge) so req.ip reflects the real
  // client and X-Forwarded-For cannot be spoofed by random clients.
  app.set("trust proxy", 1);

  // Baseline security response headers. We deliberately stop short of a full
  // Content-Security-Policy here because the app loads Google Fonts, inline
  // styles from Tailwind v4, and a handful of third-party scripts that need
  // their own audited allow-list before CSP can be turned on without breakage.
  // Routes that are deliberately designed to be embedded in a customer's
  // own website via <iframe> (the public enquiry form is the main one).
  // Keep this list narrow — every entry weakens clickjacking protection on
  // that specific URL.
  const EMBEDDABLE_PATH_PREFIXES = [
    "/enquire",     // /enquire and /enquire/:slug — public lead form
  ];
  function isEmbeddablePath(pathname: string): boolean {
    return EMBEDDABLE_PATH_PREFIXES.some(p => pathname === p || pathname.startsWith(p + "/"));
  }

  app.use((req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    // SAMEORIGIN by default to defeat clickjacking, but omit on routes that
    // are intentionally embeddable (e.g. the enquiry form embedded in a
    // venue's marketing site like barfranco.nz). Browsers treat an absent
    // X-Frame-Options as "framing allowed".
    if (!isEmbeddablePath(req.path)) {
      res.setHeader("X-Frame-Options", "SAMEORIGIN");
    }
    res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
    res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
    if (process.env.NODE_ENV === "production") {
      res.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
    }
    next();
  });

  const server = createServer(app);

  // Deep health check — actually pings the DB, so Render marks the instance
  // unhealthy (and restarts / stops routing to it) when Postgres is down,
  // instead of the old `/` check that served the static SPA and stayed
  // "healthy" over a broken database. Registered before the body parser so a
  // huge/garbage body can't affect it.
  app.get("/healthz", async (_req, res) => {
    const ok = await pingDb();
    res.status(ok ? 200 : 503).json({ status: ok ? "ok" : "degraded", db: ok });
  });

  // Body parser. 10MB comfortably covers the app's JSON payloads (runsheets,
  // floor-plan canvases); binary uploads go through multer on their own
  // routes, so the old 50MB JSON limit was just a memory-exhaustion DoS
  // vector on a 512MB instance.
  // Xero webhook — needs the RAW body (the signature covers exact bytes), so
  // it mounts ahead of the JSON parser like the GitHub webhook above.
  app.post("/api/xero/webhook", express.raw({ type: "*/*", limit: "5mb" }), handleXeroWebhook);

  // The older Now Book It connection's inbound webhook is switched off:
  // 410 Gone, nothing imported, nothing read (server/_core/oldNbiWebhook.ts).
  registerOldNbiWebhookGone(app);

  app.use(express.json({ limit: "10mb" }));
  app.use(express.urlencoded({ limit: "10mb", extended: true }));

  // The old Manus OAuth callback (/api/oauth/callback) exists only when an
  // OAuth server is configured; sign-in is the password login otherwise.
  if (ENV.oAuthServerUrl) registerOAuthRoutes(app);
  // Two-step sign-in: the code after the password (server/auth/twoStepRoutes.ts).
  {
    const { registerTwoStepRoutes } = await import("../auth/twoStepRoutes");
    registerTwoStepRoutes(app);
  }

  // Tiny in-memory rate limiter (per IP) for the public login endpoint to slow
  // down brute-force attempts against ADMIN_PASSWORD. 10 failed attempts / 5 min
  // window; a successful sign-in doesn't count against anyone.
  const { createLoginLimiter } = await import("./loginRateLimit");
  const loginLimiter = createLoginLimiter(10, 5 * 60 * 1000);
  function getClientIp(req: express.Request): string {
    // Cloudflare fronts Render in production, so req.ip (one trusted hop) is
    // Cloudflare's egress address — shared by many visitors. The login limiter
    // keyed on it would lock out everyone behind an edge after 10 bad
    // attempts by anyone. CF-Connecting-IP carries the real client.
    const cf = req.headers["cf-connecting-ip"]?.toString().trim();
    if (cf) return cf;
    return req.ip || "unknown";
  }

  // Local password login. Two modes:
  //   1. { password }            → original single-admin ADMIN_PASSWORD flow
  //   2. { email, password }     → per-user login via users.passwordHash
  //                                (created by an admin in Settings → Team)
  // In mode 2 the session is issued for the WORKSPACE OWNER, not the
  // credential user — that way every existing data query (all scoped by
  // ctx.user.id) just keeps working without any per-row plumbing.
  app.post("/api/auth/local-login", async (req, res) => {
    try {
      const ip = getClientIp(req);
      if (!loginLimiter.attempt(ip)) {
        res.status(429).json({ error: "Too many login attempts. Please wait a few minutes and try again." });
        return;
      }
      const { password, email } = req.body ?? {};
      if (!password || typeof password !== "string") {
        res.status(400).json({ error: "Password is required." });
        return;
      }

      // Mode 2: email + password lookup against users table.
      if (email && typeof email === "string") {
        const bcrypt = await import("bcryptjs");
        const { getDb } = await import("../db");
        const { users: usersTable } = await import("../../drizzle/schema");
        const { eq } = await import("drizzle-orm");
        const db = await getDb();
        if (!db) {
          res.status(503).json({ error: "Database not available." });
          return;
        }
        const normalizedEmail = email.trim().toLowerCase();
        const rows = await db.select().from(usersTable).where(eq(usersTable.email, normalizedEmail)).limit(1);
        const credUser = rows[0];
        // Use a constant-ish branch so timing doesn't leak whether the email exists.
        const hash = credUser?.passwordHash ?? "$2b$10$invalidinvalidinvalidinvalidinvalidinvalidinvalidinvalidi";
        const ok = await bcrypt.compare(password, hash);
        if (!credUser || !credUser.passwordHash || !ok) {
          res.status(401).json({ error: "Incorrect email or password." });
          return;
        }
        // Resolve which workspace this login belongs to.
        let sessionUser = credUser;
        if (credUser.workspaceOwnerId) {
          const ownerRows = await db.select().from(usersTable).where(eq(usersTable.id, credUser.workspaceOwnerId)).limit(1);
          if (ownerRows[0]) sessionUser = ownerRows[0];
        }
        // Stamp last login on the credential row (helps the admin see who's active).
        await db.update(usersTable).set({ lastSignedIn: new Date() }).where(eq(usersTable.id, credUser.id));
        // A staff login runs inside the owner's workspace but is flagged so the
        // server can restrict it — the flag rides in the signed session, not in
        // anything the browser can change.
        // An extra login carries its own id so it can be checked (and ended
        // when removed) on every request.
        const loginId = credUser.workspaceOwnerId ? credUser.id : undefined;
        const session = credUser.isStaff
          ? { openId: sessionUser.openId, appId: ENV.appId, name: credUser.name ?? "Staff", isStaff: true, loginId }
          : { openId: sessionUser.openId, appId: ENV.appId, name: (loginId ? credUser.name : sessionUser.name) ?? "Admin", loginId };
        // Two-step sign-in: the session is issued only after the app code
        // when it applies (server/auth/twoStep.ts).
        const { beginSignIn, loginSubject, ownerSubject } = await import("../auth/twoStep");
        const subject = loginId ? loginSubject(credUser, sessionUser.id) : ownerSubject(credUser);
        const twoStep = await beginSignIn(req, res, { session, expiresInMs: ONE_YEAR_MS, subject });
        loginLimiter.succeeded(ip);
        res.json({ success: true, twoStep });
        return;
      }

      // Mode 1: shared ADMIN_PASSWORD (bootstrap / owner).
      const adminPassword = ENV.adminPassword;
      if (!adminPassword) {
        res.status(503).json({ error: "Local login is not configured. Set the ADMIN_PASSWORD environment variable." });
        return;
      }
      // Constant-time compare so response timing can't be used to recover the
      // shared admin password character-by-character. Length-pad to equal
      // buffers first (timingSafeEqual throws on length mismatch).
      const a = Buffer.from(String(password));
      const b = Buffer.from(adminPassword);
      const passwordOk = a.length === b.length && crypto.timingSafeEqual(a, b);
      if (!passwordOk) {
        res.status(401).json({ error: "Incorrect password." });
        return;
      }

      const openId = "local-admin";
      // With no database configured at all (local dev), the password-only
      // owner signs in as a synthetic user (authenticateRequest handles
      // local-*). Where a database is configured it must be reachable: the
      // owner's two-step sign-in is kept there.
      if (!ENV.databaseUrl) {
        const token = await sdk.createSessionToken(openId, { name: "Admin" });
        res.cookie(COOKIE_NAME, token, { ...getSessionCookieOptions(req), maxAge: ONE_YEAR_MS });
        loginLimiter.succeeded(ip);
        res.json({ success: true, twoStep: null });
        return;
      }
      await upsertUser({
        openId,
        name: "Admin",
        email: null,
        loginMethod: "local",
        role: "admin",
        lastSignedIn: new Date(),
      });
      const owner = await getUserByOpenId(openId);
      if (!owner) {
        res.status(503).json({ error: "Database not available." });
        return;
      }
      const { beginSignIn, ownerSubject } = await import("../auth/twoStep");
      // This login has no email: the authenticator app shows the venue's name.
      const { getVenueSettings } = await import("../db");
      const venueName = (await getVenueSettings(owner.id).catch(() => null))?.name?.trim();
      const twoStep = await beginSignIn(req, res, {
        session: { openId, appId: ENV.appId, name: "Admin" },
        expiresInMs: ONE_YEAR_MS,
        subject: { ...ownerSubject(owner), account: (venueName || "Owner").slice(0, 120) },
      });
      loginLimiter.succeeded(ip);
      res.json({ success: true, twoStep });
    } catch (e: any) {
      console.error("[LocalLogin] Error:", e);
      res.status(500).json({ error: "Login failed." });
    }
  });

  // Team member login via access token
  app.get("/api/team-login/:token", async (req, res) => {
    try {
      const { token } = req.params;
      const { getDb } = await import('../db');
      const { teamMembers, users } = await import('../../drizzle/schema');
      const { eq, and } = await import('drizzle-orm');
      const db = await getDb();
      if (!db) { res.status(500).json({ error: 'DB unavailable' }); return; }
      const [member] = await db.select().from(teamMembers)
        .where(and(eq(teamMembers.accessToken, token), eq(teamMembers.isActive, true)))
        .limit(1);
      if (!member) { res.status(404).send('<h2>Invalid or revoked link</h2><p>Ask your venue manager for a new link.</p>'); return; }
      const [owner] = await db.select().from(users).where(eq(users.id, member.ownerId)).limit(1);
      if (!owner) { res.status(404).send('<h2>Account not found</h2>'); return; }
      await db.update(teamMembers).set({ lastAccessedAt: Date.now() }).where(eq(teamMembers.id, member.id));
      // A Manager or Admin link asks for the app code too (two-step sign-in).
      const { beginSignIn, teamSubject } = await import('../auth/twoStep');
      const twoStep = await beginSignIn(req, res, {
        session: { openId: owner.openId, appId: ENV.appId, name: member.name, isTeamMember: true, teamMemberId: member.id },
        expiresInMs: 30 * 24 * 60 * 60 * 1000,
        subject: teamSubject(member),
      });
      res.redirect(twoStep ? '/two-step' : '/dashboard');
    } catch (e: any) {
      console.error('[TeamLogin] Error:', e);
      res.status(500).json({ error: 'Login failed' });
    }
  });

  // PDF endpoints are expensive (puppeteer/pdfkit + DB fan-out) and the
  // public ones are auth'd only by an unguessable token in the URL. Rate-
  // limit per IP to blunt brute-force token guessing and runaway-cost abuse.
  const { expressRateLimit } = await import("./rateLimit");
  const pdfPublicLimit = expressRateLimit("pdf:public", 30, 60_000);
  const pdfAuthLimit = expressRateLimit("pdf:auth", 60, 60_000);

  // Self-serve sign-up: create a venue owner (users + venue_settings) and sign
  // them straight in. Rate-limited hard — account creation should be a trickle,
  // not a flood. Never logs the submitted email or password.
  const signupLimit = expressRateLimit("auth:signup", 5, 60 * 60_000); // 5 / hour / IP
  app.post("/api/auth/signup", signupLimit, async (req, res) => {
    try {
      const { email, password, name, venueName } = req.body ?? {};
      if (typeof email !== "string" || typeof password !== "string") {
        res.status(400).json({ error: "Email and password are required." });
        return;
      }
      const { createVenueOwner, SignupError } = await import("../signup");
      let owner;
      try {
        owner = await createVenueOwner({
          email, password,
          name: typeof name === "string" ? name : undefined,
          venueName: typeof venueName === "string" ? venueName : undefined,
        });
      } catch (err) {
        if (err instanceof SignupError) {
          res.status(err.code === "email_taken" ? 409 : err.code === "db_unavailable" ? 503 : 400).json({ error: err.message });
          return;
        }
        throw err;
      }
      // A new owner sets up two-step sign-in straight away.
      const { beginSignIn, ownerSubject } = await import("../auth/twoStep");
      const twoStep = await beginSignIn(req, res, {
        session: { openId: owner.openId, appId: ENV.appId, name: owner.name },
        expiresInMs: ONE_YEAR_MS,
        subject: ownerSubject(owner),
      });
      res.json({ success: true, twoStep });
    } catch (e: any) {
      console.error("[Signup] Error:", e?.message ?? e);
      res.status(500).json({ error: "Sign-up failed. Please try again." });
    }
  });

  // Proposal PDF download (public — uses publicToken for auth)
  app.get("/api/proposal-pdf/:token", pdfPublicLimit, handleProposalPdf);
  // Proposal photos — public, but only with the proposal's own token.
  app.get("/api/proposal-photo/:token/:id", expressRateLimit("photo:public", 240, 60_000), (req, res) => {
    import("../proposalPhotos").then(m => m.handleProposalPhoto(req, res)).catch(() => res.status(500).end());
  });
  // Client portal uploads — public, but only with the portal's own token.
  app.get("/api/portal-upload/:token/:id", expressRateLimit("portalupload:public", 240, 60_000), (req, res) => {
    import("../portalUploads").then(m => m.handlePortalUpload(req, res)).catch(() => res.status(500).end());
  });

  // Floor Plan PDF download (public — share token acts as auth)
  app.get("/api/floor-plan-pdf/:token", pdfPublicLimit, handleFloorPlanPdf);

  // Several events' run sheets as one PDF ("print the week"). Registered
  // before /api/beo/:bookingId so "batch" isn't read as a booking id.
  app.get("/api/beo/batch", pdfAuthLimit, (req, res, next) => {
    createContext({ req: req as any, res: res as any, info: {} as any }).then(ctx => {
      (req as any).user = ctx.user;
      handleBeoBatchPdf(req, res).catch(next);
    }).catch(next);
  });

  // BEO PDF download (requires session auth)
  app.get("/api/beo/:bookingId", pdfAuthLimit, (req, res, next) => {
    createContext({ req: req as any, res: res as any, info: {} as any }).then(ctx => {
      (req as any).user = ctx.user;
      handleBeoPdf(req, res);
    }).catch(next);
  });

  // BEO Live Link — public, token-gated. Used as the customer-facing event pack.
  app.get("/api/beo/public/:token", pdfPublicLimit, handleBeoPdfPublic);

  // BEO Live Staff Link — token-gated (staff-portal link). Renders the exact
  // internal BEO so the live staff link mirrors the printed BEO 1:1.
  app.get("/api/beo/staff/:token", pdfPublicLimit, handleBeoPdfStaff);

  // Xero OAuth — connect starts the consent flow (owner session required),
  // callback receives the code from Xero and stores tokens. Rate-limited to
  // keep the public callback from being hammered.
  const xeroLimit = expressRateLimit("xero:oauth", 20, 60_000);
  app.get("/api/xero/connect", xeroLimit, handleXeroConnect);
  app.get("/api/xero/callback", xeroLimit, handleXeroCallback);

  // NOTE: The old /api/staff-sheet/:runsheetId route and staffSheetPdf.ts
  // have been removed. The BEO (handleBeoPdf above) is now the single
  // staff-facing document — used by the runsheet "BEO PDF" header
  // button, the staff briefing email attachment, and the booking
  // download. Don't reintroduce a second staff PDF.

  // Bar Franco's own tools, for the platform owner's workspace only (server/toolPages.ts).
  const { registerToolPages } = await import("../toolPages");
  registerToolPages(app, { authenticate: req => sdk.authenticateWithAccess(req) });

  // Serve uploaded files statically
  const uploadsDir = path.join(process.cwd(), "public", "uploads");
  if (!fs.existsSync(uploadsDir)) fs.mkdirSync(uploadsDir, { recursive: true });
  app.use("/uploads", express.static(uploadsDir));

  // Image upload endpoint — requires authenticated session and restricts file types.
  const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } });
  // NB: SVG is intentionally excluded — uploads are served from /uploads on the
  // same origin, and SVG can embed <script> resulting in stored XSS.
  const ALLOWED_IMAGE_EXTS = new Set(["jpg", "jpeg", "png", "gif", "webp"]);
  app.post("/api/upload-image", upload.single("file"), async (req, res) => {
    try {
      // Require an authenticated session — without this, anyone on the public internet
      // can write 10MB files to the server filesystem under /uploads.
      const user = await sdk.authenticateRequest(req).catch(() => null);
      if (!user) { res.status(401).json({ error: "Unauthorized" }); return; }
      const multerReq = req as express.Request & { file?: Express.Multer.File };
      if (!multerReq.file) { res.status(400).json({ error: "No file" }); return; }
      // Whitelist by mime AND extension to block scripts/HTML uploads being served from /uploads.
      const mime = multerReq.file.mimetype || "";
      const rawExt = (multerReq.file.originalname.split(".").pop() ?? "").toLowerCase();
      const ext = ALLOWED_IMAGE_EXTS.has(rawExt) ? rawExt : "";
      if (!mime.startsWith("image/") || !ext) {
        res.status(400).json({ error: "Only image files are allowed" });
        return;
      }
      const filename = `${Date.now()}-${Math.random().toString(36).slice(2)}.${ext}`;
      const filePath = path.join(uploadsDir, filename);
      fs.writeFileSync(filePath, multerReq.file.buffer);
      const url = `/uploads/${filename}`;
      res.json({ url });
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  // PDF upload endpoint — used by runsheet attachments (drinks menus, etc).
  // Authenticated. Whitelisted to application/pdf to keep /uploads safe.
  app.post("/api/upload-pdf", upload.single("file"), async (req, res) => {
    try {
      const user = await sdk.authenticateRequest(req).catch(() => null);
      if (!user) { res.status(401).json({ error: "Unauthorized" }); return; }
      const multerReq = req as express.Request & { file?: Express.Multer.File };
      if (!multerReq.file) { res.status(400).json({ error: "No file" }); return; }
      const mime = multerReq.file.mimetype || "";
      const rawExt = (multerReq.file.originalname.split(".").pop() ?? "").toLowerCase();
      if (mime !== "application/pdf" || rawExt !== "pdf") {
        res.status(400).json({ error: "Only PDF files are allowed" });
        return;
      }
      const filename = `${Date.now()}-${Math.random().toString(36).slice(2)}.pdf`;
      const filePath = path.join(uploadsDir, filename);
      fs.writeFileSync(filePath, multerReq.file.buffer);
      res.json({
        url: `/uploads/${filename}`,
        name: multerReq.file.originalname,
        size: multerReq.file.size,
        contentType: "application/pdf",
      });
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  // MCP (Model Context Protocol) endpoint — for Claude / external AI integrations.
  // Token auth via `Authorization: Bearer vfk_...`. See server/mcp.ts.
  app.post("/mcp", (req, res) => {
    import("../mcp").then(({ handleMcp }) => handleMcp(req, res)).catch(err => {
      console.error("[MCP] mount error:", err);
      if (!res.headersSent) res.status(500).json({ error: "mcp_unavailable" });
    });
  });
  app.get("/mcp", (_req, res) => {
    res.status(405).json({ error: "Use POST for MCP requests" });
  });

  // tRPC API
  app.use(
    "/api/trpc",
    createExpressMiddleware({
      router: appRouter,
      createContext,
      // Unexpected failures used to leave no trace at all; the enquiry
      // form's refusals are logged too, without what was typed (trpcErrorLog.ts).
      onError: logTrpcError,
    })
  );
  // development mode uses Vite, production mode uses static files
  if (process.env.NODE_ENV === "development") {
    await setupVite(app, server);
  } else {
    serveStatic(app);
  }

  // Global error handler — catches anything a route forwarded via next(err)
  // (or a body-parser rejection, e.g. payload-too-large / malformed JSON) and
  // returns a clean JSON error instead of leaking a stack trace or hanging.
  app.use((err: any, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    const status = Number(err?.status || err?.statusCode) || 500;
    if (status >= 500) console.error("[express] unhandled route error:", err);
    if (res.headersSent) return;
    res.status(status).json({ error: status >= 500 ? "Internal server error" : (err?.message ?? "Request error") });
  });

  const preferredPort = parseInt(process.env.PORT || "5000");
  const port = await findAvailablePort(preferredPort);

  if (port !== preferredPort) {
    console.log(`Port ${preferredPort} is busy, using port ${port} instead`);
  }

  server.listen(port, () => {
    console.log(`Server running on http://localhost:${port}/`);
    // Follow-ups, reply-overdue alerts, hold expiry, inbox polling, the weekly
    // report, the Xero sync… (server/backgroundJobs.ts; DISABLE_BACKGROUND_JOBS stops them all)
    void (async () => { const { startBackgroundJobs } = await import("../backgroundJobs"); await startBackgroundJobs(); })();
    // Bar Franco's Event menus 2026 (once, Bar Franco only). There is no boot
    // job that adds drinks to other venues' catalogues any more.
    void (async () => {
      const { runEventMenus2026Backfill } = await import("../eventMenus2026Backfill");
      await runEventMenus2026Backfill();
    })();
  });
}

// Last-resort guards so a stray async error can't take down the single web
// instance. A rejected promise or a throw from a background task (puppeteer,
// nodemailer, an idle DB client) is logged and swallowed rather than crashing
// the process — the request that triggered it still fails, but the server
// stays up for everyone else.
process.on("unhandledRejection", (reason) => {
  console.error("[process] unhandledRejection:", reason);
});
process.on("uncaughtException", (err) => {
  console.error("[process] uncaughtException:", err);
});

startServer().catch((err) => {
  console.error("[server] fatal startup error:", err);
  process.exit(1);
});
