// Pickup coordination: signup cutoffs, choosing a week, size and capacity,
// SKIP / HANDOFF, the driver link, volunteer confirmations, hub deliveries
// and drop-off pledges that go quiet. The clock is pinned to New York times.
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";

process.env.OFFLINE_CLASSIFIER = "1";

const { Store } = await import("../src/store.js");
const { seed } = await import("../src/seed.js");
const flow = await import("../src/flow.js");
const { handleInbound } = flow;
const { setNow, cutoffPassed } = await import("../src/time.js");
const { eligibleRuns, unitsFor } = await import("../src/runs.js");

// Wed Dec 9 2026, noon in New York (17:00 UTC).
const WED_NOON = "2026-12-09T17:00:00Z";

let store;
beforeEach(() => {
  setNow(WED_NOON);
  store = new Store(":memory:");
  seed(store);
});
afterEach(() => setNow(null));

const say = (phone, text) => handleInbound(store, { phone, text });
const zone = (id) => store.get("zones", id);
const stateOf = (phone) => store.find("conversations", (c) => c.phone === phone).state;
const itemsOf = (phone) => {
  const d = store.find("donors", (x) => x.phone === phone);
  return store.filter("items", (i) => i.donor_id === d.id);
};

/** Park Slope donor with kids' coats matched and an address on file, at the "1 = pickup" prompt. */
async function coatsReady(phone, { address = "412 5th Ave Apt 2" } = {}) {
  await say(phone, "11215");
  await say(phone, "2 kids winter coats, good");
  await say(phone, "1");
  if (address) return say(phone, address);
}

// --- 1–2. Cutoffs and choosing a week -------------------------------------

test("signup cutoff uses New York time and rolls over to the next week", () => {
  const bk = zone("zone_bk");
  // Thu Dec 10, 7:59pm NY: Saturday the 12th is still open.
  assert.equal(cutoffPassed(bk, "2026-12-12", new Date("2026-12-11T00:59:00Z")), false);
  // Thu 8:00pm NY is already Friday in UTC; the cutoff has passed.
  assert.equal(cutoffPassed(bk, "2026-12-12", new Date("2026-12-11T01:00:00Z")), true);
  setNow("2026-12-11T01:30:00Z");
  assert.deepEqual(eligibleRuns(store, bk).map((r) => r.date), ["2026-12-19", "2026-12-26"]);
  // SoHo's Wednesday pickup closes Monday 8pm.
  const soho = zone("zone_soho");
  setNow("2026-12-15T00:59:00Z"); // Mon Dec 14, 7:59pm NY
  assert.equal(eligibleRuns(store, soho)[0].date, "2026-12-16");
  setNow("2026-12-15T01:01:00Z"); // Mon 8:01pm NY
  assert.equal(eligibleRuns(store, soho)[0].date, "2026-12-23");
});

test("choosing week 1 vs week 2", async () => {
  let r = await coatsReady("sim:w1");
  assert.match(r, /Which pickup works\?\n1 = Sat, Dec 12\n2 = Sat, Dec 19/);
  assert.equal(stateOf("sim:w1"), "awaiting_pickup_date");
  r = await say("sim:w1", "1");
  assert.match(r, /Sat, Dec 12 pickup/);
  assert.equal(store.get("runs", itemsOf("sim:w1")[0].run_id).date, "2026-12-12");

  r = await coatsReady("sim:w2");
  r = await say("sim:w2", "2");
  assert.match(r, /Sat, Dec 19 pickup/);
  assert.equal(store.get("runs", itemsOf("sim:w2")[0].run_id).date, "2026-12-19");
});

test("the week's 1/2 doesn't collide with the 1 = pickup / 2 = drop-off prompt", async () => {
  await say("sim:c", "11215");
  await say("sim:c", "2 kids winter coats, good");
  let r = await say("sim:c", "1"); // pickup
  assert.match(r, /street address/);
  r = await say("sim:c", "12 Garfield Pl");
  assert.match(r, /Which pickup works/);
  r = await say("sim:c", "2"); // week 2, not drop-off
  assert.match(r, /Dec 19 pickup/);
  assert.equal(itemsOf("sim:c")[0].status, "pickup_scheduled");
});

test("only one eligible run: booked without asking", async () => {
  // Fill this Saturday's run, so within the next weeks only the 19th... and the 26th remain: fill the 26th too.
  const bk = zone("zone_bk");
  for (const date of ["2026-12-12", "2026-12-26"]) {
    const run = store.find("runs", (r) => r.zone_id === bk.id && r.date === date);
    store.update("runs", run.id, { capacity_units: 0 });
  }
  const r = await coatsReady("sim:one");
  assert.match(r, /You're on the Sat, Dec 19 pickup/);
});

test("choosing a week after its cutoff passed offers the open weeks again", async () => {
  await coatsReady("sim:late");
  setNow("2026-12-11T02:00:00Z"); // Thu 9pm NY: the 12th closed while they were deciding
  const r = await say("sim:late", "1");
  assert.match(r, /Dec 12 pickup just closed/);
  assert.match(r, /1 = Sat, Dec 19/);
});

// --- 3. Size and capacity ---------------------------------------------------

test("capacity by units: furniture fills a run before the stop cap does", async () => {
  const bk = zone("zone_bk");
  const run12 = store.find("runs", (r) => r.zone_id === bk.id && r.date === "2026-12-12");
  store.update("runs", run12.id, { capacity_units: 5 });
  assert.equal(unitsFor({ size: "bag", quantity: 3 }), 1, "a bag counts once, whatever is in it");
  assert.equal(unitsFor({ size: "small_furniture", quantity: 2 }), 8, "furniture counts per piece");

  // 2 chairs = 8 units: too much for the 12th (5 units), so the first option is the 19th.
  await say("sim:ch", "11215");
  let r = await say("sim:ch", "2 chairs, good");
  r = await say("sim:ch", "1");
  r = await say("sim:ch", "50 Prospect Park W");
  assert.match(r, /1 = Sat, Dec 19/);
  assert.doesNotMatch(r, /Dec 12/);

  // Coats (1 unit) still fit on the 12th.
  r = await coatsReady("sim:bagonly");
  assert.match(r, /1 = Sat, Dec 12/);
});

test("the stop cap still applies", async () => {
  const run12 = store.find("runs", (r) => r.zone_id === "zone_bk" && r.date === "2026-12-12");
  store.update("runs", run12.id, { capacity_stops: 1 });
  await coatsReady("sim:s1");
  await say("sim:s1", "1");
  const r = await coatsReady("sim:s2");
  assert.match(r, /1 = Sat, Dec 19/);
});

test("a large item in a zone without large pickups is offered drop-off only", async () => {
  await say("sim:big", "11215");
  let r = await say("sim:big", "dresser, good condition");
  assert.match(r, /too big for our volunteer cars/);
  assert.doesNotMatch(r, /1 = Volunteer/);
  r = await say("sim:big", "1");
  assert.match(r, /too big/);
  assert.equal(itemsOf("sim:big")[0].status, "matched", "nothing was booked");
  r = await say("sim:big", "2");
  assert.match(r, /Here's where to bring it/);
  assert.equal(itemsOf("sim:big")[0].status, "dropoff_pledged");

  // A zone that allows large pickups offers pickup as usual.
  store.update("zones", "zone_bk", { pickup_allows_large: true });
  await say("sim:big2", "11215");
  r = await say("sim:big2", "dresser, good condition");
  assert.match(r, /1 = Volunteer stoop pickup/);
});

test("size is folded into the one follow-up question, never asked separately", async () => {
  await say("sim:carrier", "11238");
  let r = await say("sim:carrier", "baby carrier");
  assert.match(r, /condition.*bag or box/is);
  r = await say("sim:carrier", "good, fits in a bag");
  assert.match(r, /How should it get there/);
  assert.equal(itemsOf("sim:carrier")[0].size, "bag");
});

// --- 4. Reminders, SKIP and hand-offs ----------------------------------------

test("night-before reminder offers SKIP, and SKIP moves the pickup a week", async () => {
  await coatsReady("sim:skip");
  let r = await say("sim:skip", "1");
  assert.match(r, /Reply HANDOFF/);
  const item = itemsOf("sim:skip")[0];
  const run12 = store.get("runs", item.run_id);
  const [reminder] = flow.pickupReminders(store, run12.id);
  assert.equal(reminder.phone, "sim:skip");
  assert.match(reminder.text, /Reply SKIP if it won't be ready and we'll move you to next week/);

  setNow("2026-12-11T23:00:00Z"); // Fri 6pm NY, after the reminder: the 12th's cutoff has passed
  r = await say("sim:skip", "SKIP");
  assert.match(r, /moved to the Sat, Dec 19 pickup/);
  const moved = store.get("items", item.id);
  assert.equal(store.get("runs", moved.run_id).date, "2026-12-19");
  assert.equal(moved.status, "pickup_scheduled");
  assert.equal(flow.pickupReminders(store, run12.id).length, 0, "no reminder for the old run");
});

test("SKIP with no pickup scheduled explains kindly", async () => {
  await say("sim:noskip", "11215");
  const r = await say("sim:noskip", "skip");
  assert.match(r, /don't have a pickup scheduled/);
});

test("HANDOFF marks the pickup as a hand-off; SoHo business stops always are", async () => {
  await coatsReady("sim:ho");
  await say("sim:ho", "1");
  const r = await say("sim:ho", "HANDOFF");
  assert.match(r, /driver will text/);
  assert.equal(itemsOf("sim:ho")[0].handoff, true);

  await say("sim:soho", "10012");
  await say("sim:soho", "3 kids winter coats, good");
  await say("sim:soho", "1");
  let s = await say("sim:soho", "130 Prince St");
  s = await say("sim:soho", "1");
  assert.match(s, /about 10 minutes away/);
  assert.doesNotMatch(s, /Reply HANDOFF/);
  assert.equal(itemsOf("sim:soho")[0].handoff, true);
});
