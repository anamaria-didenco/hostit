/**
 * `pnpm nbi:fake` — run the fake Now Book It on this computer for try-outs.
 *
 *   pnpm nbi:fake                 # http://127.0.0.1:5491
 *   pnpm nbi:fake --port 5492 --webhooks-on
 *
 * Then start VenueFlow with NBI_PLATFORM_BASE_URL=http://127.0.0.1:5491 and,
 * in Settings → Integrations → Now Book It, use the venue ID and a key
 * printed below. All data is invented; nothing leaves this computer.
 */
import { createFakeNbi, DEMO_KEY, DEMO_KEY_NO_WEBHOOKS, DEMO_VENUE_ID, startFakeNbiServer } from "./fakeNbi";

const args = process.argv.slice(2);
const flag = (name: string) => args.includes(name);
const value = (name: string, fallback: string) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};

const port = Number(value("--port", "5491"));
const fake = createFakeNbi();
if (flag("--webhooks-on")) fake.setWebhooksEnabled(true);

startFakeNbiServer(fake, port).then(({ url }) => {
  console.log(`Fake Now Book It listening on ${url}`);
  console.log(`  NBI_PLATFORM_BASE_URL=${url}`);
  console.log(`  Venue ID: ${DEMO_VENUE_ID}`);
  console.log(`  API key (reservations + webhooks): ${DEMO_KEY}`);
  console.log(`  API key (reservations only):       ${DEMO_KEY_NO_WEBHOOKS}`);
  console.log(`  Webhooks: ${flag("--webhooks-on") ? "on" : "off (POST /__fake/webhooks {\"on\":true} to switch on)"}`);
}).catch((e) => {
  console.error(`Couldn't start the fake Now Book It: ${e?.message ?? e}`);
  process.exit(1);
});
