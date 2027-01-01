/**
 * Bar Franco's own tools (the End of Night cash-up and the supplier ordering
 * guide). They are not public files: they live in server/private (copied to
 * dist/private by the build) and are served only to a signed-in session of
 * the platform owner's workspace. Everyone else gets a plain 404, so the
 * pages' existence isn't confirmed either.
 */
import type { Express, Request, Response } from "express";
import fs from "fs";
import path from "path";
import type { User } from "../drizzle/schema";
import { isPlatformOwner } from "./platformOwner";

/** URL → file in the private folder. */
export const TOOL_PAGES: Record<string, string> = {
  "/tools/eon-report": "eon-report.html",
  "/tools/ordering-guide": "ordering-guide.html",
};

/** Where these pages used to be public. They now answer 404. */
export const OLD_PUBLIC_TOOL_URLS = ["/eon-report.html", "/ordering-guide.html"];

/** dist/private next to the bundled server, else server/private in the repo. */
export function privatePagesDir(): string {
  const candidates = [
    path.resolve(import.meta.dirname, "private"),
    path.resolve(import.meta.dirname, "..", "private"),
    path.resolve(process.cwd(), "dist", "private"),
    path.resolve(process.cwd(), "server", "private"),
  ];
  return candidates.find(d => fs.existsSync(path.join(d, "eon-report.html"))) ?? candidates[candidates.length - 1];
}

type Authenticate = (req: Request) => Promise<{ user: User }>;

function notFound(res: Response) {
  res.status(404).type("text/plain").send("Not found");
}

export function registerToolPages(app: Express, opts: { authenticate: Authenticate; dir?: string }) {
  const dir = opts.dir ?? privatePagesDir();
  for (const url of OLD_PUBLIC_TOOL_URLS) app.get(url, (_req, res) => notFound(res));
  for (const [url, file] of Object.entries(TOOL_PAGES)) {
    app.get(url, async (req, res) => {
      const user = await opts.authenticate(req).then(a => a.user).catch(() => null);
      if (!isPlatformOwner(user)) return notFound(res);
      res.setHeader("Cache-Control", "private, no-store");
      res.setHeader("X-Robots-Tag", "noindex, nofollow");
      res.sendFile(path.join(dir, file), err => {
        if (err && !res.headersSent) notFound(res);
      });
    });
  }
}
