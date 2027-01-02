import { describe, expect, it } from "vitest";
import fs from "fs";
import path from "path";

/**
 * What the server wires up at start (server/_core/index.ts), checked in the
 * source because startServer isn't importable on its own.
 */
const root = path.resolve(import.meta.dirname, "..");
const index = fs.readFileSync(path.join(root, "server", "_core", "index.ts"), "utf8");

describe("server start-up wiring", () => {
  it("registers the old Manus OAuth callback only when an OAuth server is configured", () => {
    expect(index).toMatch(/if \(ENV\.oAuthServerUrl\) registerOAuthRoutes\(app\);/);
    expect(index.match(/registerOAuthRoutes\(app\)/g)).toHaveLength(1);
  });

  it("no longer copies Bar Franco's drinks into other venues' catalogues on boot", () => {
    expect(index).not.toMatch(/seedDrinksCatalog/);
    expect(fs.existsSync(path.join(root, "server", "seedDrinksCatalog.ts"))).toBe(false);
    // Bar Franco's own once-only menu update still runs.
    expect(index).toMatch(/runEventMenus2026Backfill\(\)/);
  });

  it("serves Bar Franco's tools through the gated route, not as public files", () => {
    expect(index).toMatch(/registerToolPages\(app, \{ authenticate: req => sdk\.authenticateWithAccess\(req\) \}\)/);
    // Registered before the static files and the app's catch-all.
    expect(index.indexOf("registerToolPages(app")).toBeLessThan(index.indexOf("serveStatic(app)"));
  });
});
