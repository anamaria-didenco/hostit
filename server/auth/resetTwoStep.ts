/**
 * Break-glass: the owner lost their phone AND their backup codes. Run on the
 * server (Render → Shell), with the owner's email, or "owner" for the
 * password-only owner login:
 *
 *   pnpm two-step:reset owner
 *   pnpm two-step:reset someone@example.test
 *
 * Their two-step sign-in is removed and every session they have ends. At
 * their next sign-in (password first) they set up the app again. Anyone who
 * can run this already controls the server, so it adds no way in.
 */
import "dotenv/config";
import { eq } from "drizzle-orm";
import { users } from "../../drizzle/schema";
import { getDb } from "../db";
import { endSessionsBefore, removeFactor } from "./twoStep";

async function main() {
  const who = (process.argv[2] ?? "").trim().toLowerCase();
  if (!who) {
    console.error("Say whose two-step to reset: an email, or \"owner\" for the password-only owner login.");
    process.exit(2);
  }
  const db = await getDb();
  if (!db) { console.error("No database (DATABASE_URL)."); process.exit(1); }
  const [u] = who === "owner"
    ? await db.select().from(users).where(eq(users.openId, "local-admin")).limit(1)
    : await db.select().from(users).where(eq(users.email, who)).limit(1);
  if (!u) { console.error(`No login found for ${who}.`); process.exit(1); }
  await removeFactor({ type: "user", id: u.id });
  await endSessionsBefore({ type: "user", id: u.id });
  console.log(`Two-step sign-in reset for login #${u.id}. Sign in with the password and set up the app again.`);
  process.exit(0);
}

main().catch(e => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
