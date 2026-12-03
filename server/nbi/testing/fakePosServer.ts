/**
 * Run the fake Now Book It POS API on this computer for try-outs:
 *
 *   pnpm exec tsx server/nbi/testing/fakePosServer.ts            # http://127.0.0.1:5493
 *   pnpm exec tsx server/nbi/testing/fakePosServer.ts --port 5494
 *
 * Then start VenueFlow with NBI_POS_BASE_URL=http://127.0.0.1:5493 and, in
 * Settings → Integrations → Now Book It, choose the Function Tracker-style
 * key and paste the key printed below. All data is invented.
 */
import { createFakePos, DEMO_POS_KEY, DEMO_POS_KEY_UNLINKED, startFakePosServer } from "./fakePos";

const args = process.argv.slice(2);
const i = args.indexOf("--port");
const port = Number(i >= 0 && args[i + 1] ? args[i + 1] : "5493");

startFakePosServer(createFakePos(), port).then(({ url }) => {
  console.log(`Fake Now Book It (POS API) listening on ${url}`);
  console.log(`  NBI_POS_BASE_URL=${url}`);
  console.log(`  Key: ${DEMO_POS_KEY}`);
  console.log(`  Key not linked to a venue: ${DEMO_POS_KEY_UNLINKED}`);
  console.log(`  State: ${url}/__fake/state`);
}).catch((e) => {
  console.error(`Couldn't start the fake: ${e?.message ?? e}`);
  process.exit(1);
});
