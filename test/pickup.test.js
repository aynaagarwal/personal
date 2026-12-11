// Pickup coordination: signup cutoffs, choosing a week, size and capacity,
// SKIP / HANDOFF, the driver link, deliveries
// and drop-off pledges that go quiet. The clock is pinned to New York times.
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";

process.env.OFFLINE_CLASSIFIER = "1";

const { Store } = await import("../src/store.js");
const { seed } = await import("../src/seed.js");
const flow = await import("../src/flow.js");
const { updateSettings } = await import("../src/settings.js");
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
  await say("sim:big", "dresser, good condition");
  let r = await say("sim:big", "Sam");
  assert.match(r, /too big for our car/);
  assert.doesNotMatch(r, /1 = Stoop pickup/);
  r = await say("sim:big", "1");
  assert.match(r, /too big/);
  assert.equal(itemsOf("sim:big")[0].status, "matched", "nothing was booked");
  r = await say("sim:big", "2");
  assert.match(r, /Here's where to bring it/);
  assert.equal(itemsOf("sim:big")[0].status, "dropoff_pledged");

  // A zone that allows large pickups offers pickup as usual.
  store.update("zones", "zone_bk", { pickup_allows_large: true });
  await say("sim:big2", "11215");
  await say("sim:big2", "dresser, good condition");
  r = await say("sim:big2", "Sam");
  assert.match(r, /1 = Stoop pickup/);
});

test("size is folded into the one follow-up question, never asked separately", async () => {
  await say("sim:carrier", "11238");
  let r = await say("sim:carrier", "baby carrier");
  assert.match(r, /condition.*bag or box/is);
  r = await say("sim:carrier", "good, fits in a bag");
  assert.match(r, /first name/);
  r = await say("sim:carrier", "rather not");
  assert.match(r, /No problem!\n\nHow should it get there/);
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

// --- 5. Driver link -----------------------------------------------------------

const { createApp } = await import("../server.js");

/** Start the app on a free port; returns { url, close }. */
function serve() {
  const srv = createApp(store).listen(0);
  return { url: `http://localhost:${srv.address().port}`, close: () => srv.close() };
}
const post = (url, body = {}) => fetch(url, { method: "POST", redirect: "manual", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(body) });
const outboxTo = (phone) => store.filter("outbox", (m) => m.phone === phone).map((m) => m.text);

/** Two donors booked on the Dec 12 Park Slope run; returns the run. */
async function bookedRun() {
  await coatsReady("sim:d1", { address: "412 5th Ave Apt 2" });
  await say("sim:d1", "1");
  await coatsReady("sim:d2", { address: "88 Berkeley Pl" });
  await say("sim:d2", "1");
  return store.get("runs", itemsOf("sim:d1")[0].run_id);
}
const donorId = (phone) => store.find("donors", (d) => d.phone === phone).id;

test("the driver link shows only its own run and expires after the run date", async () => {
  const run = await bookedRun();
  updateSettings(store, { home_address: "77 Home St, Brooklyn, NY" });
  await coatsReady("sim:other", { address: "1 Other St" });
  await say("sim:other", "2"); // week 2: a different run
  const app = serve();
  try {
    let res = await fetch(`${app.url}/driver/${run.id}/${run.token}`);
    let html = await res.text();
    assert.equal(res.status, 200);
    assert.match(html, /412 5th Ave/);
    assert.match(html, /Apt 2/);
    assert.match(html, /88 Berkeley Pl/);
    assert.doesNotMatch(html, /1 Other St/, "no stops from other runs");
    assert.doesNotMatch(html, /sim:d1|sim:d2/, "no donor phone numbers");
    assert.match(html, /google\.com\/maps\/dir\/.*77%20Home%20St/, "the shelter is closed Saturdays, so the route ends at home");
    assert.match(html, /head home \(77 Home St/);

    assert.equal((await fetch(`${app.url}/driver/${run.id}/wrong-token`)).status, 404);
    const other = store.get("runs", itemsOf("sim:other")[0].run_id);
    assert.equal((await fetch(`${app.url}/driver/${other.id}/${run.token}`)).status, 404, "a token only opens its own run");

    setNow("2026-12-13T04:58:00Z"); // Sat Dec 12, 11:58pm NY: still works
    assert.equal((await fetch(`${app.url}/driver/${run.id}/${run.token}`)).status, 200);
    setNow("2026-12-13T05:00:00Z"); // Sun 12:00am NY: expired
    res = await fetch(`${app.url}/driver/${run.id}/${run.token}`);
    assert.equal(res.status, 410);
    assert.equal((await post(`${app.url}/driver/${run.id}/${run.token}/stops/${donorId("sim:d1")}/picked_up`)).status, 410);
  } finally {
    app.close();
  }
});

test("a place open on pickup day is on the route, and Delivered here sends thank-yous", async () => {
  // The example shelter is Mon–Fri; open it Saturday afternoons for this test.
  const run = await bookedRun();
  const shelter = store.get("nonprofits", itemsOf("sim:d1")[0].nonprofit_id);
  store.update("nonprofits", shelter.id, { receiving_hours: [{ dow: 6, open: "10:00", close: "16:00" }] });
  updateSettings(store, { home_address: "77 Home St, Brooklyn, NY" });
  const app = serve();
  try {
    const base = `${app.url}/driver/${run.id}/${run.token}`;
    let html = await (await fetch(base)).text();
    assert.match(html, /Drop off today/);
    assert.match(html, /open today 10am–4pm/);
    assert.match(html, /maps\/dir\/.*123%20Example%20Ave/);
    assert.doesNotMatch(html, /77%20Home%20St/, "nothing waits for a weekday, so no stop at home");
    assert.doesNotMatch(html, /Take home/);
    await post(`${base}/stops/${donorId("sim:d1")}/picked_up`);
    await post(`${base}/deliver/${shelter.id}`);
    assert.equal(itemsOf("sim:d1")[0].status, "delivered");
    assert.equal(itemsOf("sim:d2")[0].status, "pickup_scheduled", "not picked up yet, so not delivered");
    assert.match(outboxTo("sim:d1").at(-1), /just arrived at .*Thank you/);
  } finally {
    app.close();
  }
});

test("closed today, by appointment, or unclear hours → the item waits at home", async () => {
  const { receivesOnRunDay } = await import("../src/hours.js");
  const run = { date: "2026-12-12", window: "Sat 9am–12pm" };
  const sat = (open, close, extra = {}) => ({ receiving_hours: [{ dow: 6, open, close }], ...extra });
  assert.equal(receivesOnRunDay(sat("10:00", "16:00"), run), true);
  assert.equal(receivesOnRunDay(sat("09:00", "12:30"), run), false, "closes before you can get there");
  assert.equal(receivesOnRunDay(sat("10:00", "16:00", { needs_appointment: true }), run), false);
  assert.equal(receivesOnRunDay(sat("10:00", "16:00", { hours_unclear: true }), run), false);
  assert.equal(receivesOnRunDay({ receiving_hours: [{ dow: 5, open: "10:00", close: "16:00" }] }, run), false);
  assert.equal(receivesOnRunDay(sat("11:00", "17:00"), { date: "2026-12-12", window: "Sat 2pm–5pm" }), false, "UWS ends at 5pm");
  assert.equal(receivesOnRunDay(sat("11:00", "19:00"), { date: "2026-12-12", window: "Sat 2pm–5pm" }), true);
});

test("receiving hours are read from the free text, and unclear ones are flagged", async () => {
  const { parseHours } = await import("../src/hours.js");
  const h = (t) => parseHours(t);
  assert.deepEqual(h("Mon–Fri 10am–4pm").receiving_hours.map((s) => s.dow), [1, 2, 3, 4, 5]);
  assert.deepEqual(h("Sat 9am–1pm, Wed 3–7pm").receiving_hours, [{ dow: 3, open: "15:00", close: "19:00" }, { dow: 6, open: "09:00", close: "13:00" }]);
  assert.deepEqual(h("Daily 9:30am–noon and 2:30–4:30pm at the front desk").receiving_hours.filter((s) => s.dow === 1), [{ dow: 1, open: "09:30", close: "12:00" }, { dow: 1, open: "14:30", close: "16:30" }]);
  assert.deepEqual(h("Mon, Wed, Fri 9am–2:30pm, by appointment only").receiving_hours.map((s) => s.dow), [1, 3, 5]);
  assert.equal(h("Mon, Wed, Fri 9am–2:30pm, by appointment only").needs_appointment, true);
  assert.equal(h("By appointment").receiving_hours.length, 0);
  assert.equal(h("Daily 10am–5pm (one Big Reuse page says 5:30pm)").hours_unclear, true);
  assert.equal(h("Drive runs Oct 2026 – Feb 2027; participating firehouses 8am–5pm").hours_unclear, true);
  assert.equal(h("Tue & Thu 11am–5pm").hours_unclear, false);
  // Every seeded place has structured hours or a flag.
  for (const np of store.all("nonprofits")) assert.ok(np.receiving_hours.length || np.needs_appointment || np.hours_unclear, np.name);
});

test("HANDOFF stops get an On my way button that texts the donor", async () => {
  const run = await bookedRun();
  await say("sim:d2", "HANDOFF");
  const app = serve();
  try {
    const html = await (await fetch(`${app.url}/driver/${run.id}/${run.token}`)).text();
    assert.equal((html.match(/on_my_way/g) || []).length, 1, "only the hand-off stop has the button");
    await post(`${app.url}/driver/${run.id}/${run.token}/stops/${donorId("sim:d2")}/on_my_way`);
    assert.match(outboxTo("sim:d2").at(-1), /driver is about 10 minutes away/);
    await post(`${app.url}/driver/${run.id}/${run.token}/stops/${donorId("sim:d1")}/on_my_way`);
    assert.equal(outboxTo("sim:d1").length, 0, "no text for a stop that isn't a hand-off");
  } finally {
    app.close();
  }
});

test("Not found texts the donor, and replying 1 moves them to next week", async () => {
  const run = await bookedRun();
  const app = serve();
  try {
    await post(`${app.url}/driver/${run.id}/${run.token}/stops/${donorId("sim:d1")}/not_found`);
  } finally {
    app.close();
  }
  assert.equal(itemsOf("sim:d1")[0].status, "not_found");
  assert.match(outboxTo("sim:d1").at(-1), /didn't see it\. Reply 1 to move to next week's pickup, or 2 to drop it off yourself/);
  assert.equal(stateOf("sim:d1"), "awaiting_missed_pickup");
  const need = store.get("needs", itemsOf("sim:d1")[0].need_id);
  const pledged = need.qty_pledged;

  const r = await say("sim:d1", "1");
  assert.match(r, /Sat, Dec 19 pickup/);
  const item = itemsOf("sim:d1")[0];
  assert.equal(item.status, "pickup_scheduled");
  assert.equal(store.get("runs", item.run_id).date, "2026-12-19");
  assert.equal(store.get("needs", need.id).qty_pledged, pledged, "the pledge carries over, not doubled");
});

test("Not found, then 2 gives drop-off details without double-pledging", async () => {
  const run = await bookedRun();
  markNotFoundFor(run, "sim:d2");
  const need = store.get("needs", itemsOf("sim:d2")[0].need_id);
  const pledged = need.qty_pledged;
  const r = await say("sim:d2", "2");
  assert.match(r, /Here's where to bring it/);
  assert.equal(itemsOf("sim:d2")[0].status, "dropoff_pledged");
  assert.equal(store.get("needs", need.id).qty_pledged, pledged);
});
function markNotFoundFor(run, phone) {
  return flow.markNotFound(store, run.id, donorId(phone));
}

test("Can't take releases the pledge and texts the donor kindly", async () => {
  const run = await bookedRun();
  const item = itemsOf("sim:d1")[0];
  const before = store.get("needs", item.need_id).qty_pledged;
  const app = serve();
  try {
    await post(`${app.url}/driver/${run.id}/${run.token}/stops/${donorId("sim:d1")}/cant_take`, { reason: "wet" });
  } finally {
    app.close();
  }
  assert.equal(store.get("items", item.id).status, "declined");
  assert.equal(store.get("needs", item.need_id).qty_pledged, before - item.quantity);
  const text = outboxTo("sim:d1").at(-1);
  assert.match(text, /couldn't take your coats today \(it was wet\)/);
  assert.match(text, /Thank you/);
  assert.doesNotMatch(text, /reuse partner/, "the item stayed with the donor");
});

test("Picked up, then Dropped off at home moves the run's items to at_hub", async () => {
  const run = await bookedRun();
  const app = serve();
  try {
    await post(`${app.url}/driver/${run.id}/${run.token}/stops/${donorId("sim:d1")}/picked_up`);
    assert.equal(itemsOf("sim:d1")[0].status, "picked_up");
    await post(`${app.url}/driver/${run.id}/${run.token}/unloaded`);
  } finally {
    app.close();
  }
  assert.equal(itemsOf("sim:d1")[0].status, "at_hub");
  assert.equal(itemsOf("sim:d2")[0].status, "pickup_scheduled", "not picked up, so not at the hub");
});

// --- 7. Weekday deliveries from your place ----------------------------------------------------

test("items at your place go out for delivery, then delivered with a thank-you", async () => {
  const run = await bookedRun();
  const app = serve();
  const np = itemsOf("sim:d1")[0].nonprofit_id;
  try {
    const base = `${app.url}/driver/${run.id}/${run.token}`;
    await post(`${base}/stops/${donorId("sim:d1")}/picked_up`);
    await post(`${base}/stops/${donorId("sim:d2")}/picked_up`);
    await post(`${base}/unloaded`);
    assert.equal(itemsOf("sim:d1")[0].status, "at_hub");

    let html = await (await fetch(`${app.url}/admin/deliveries`)).text();
    assert.match(html, /Weekday deliveries/);
    assert.match(html, /Next open: Wed, Dec 9 10am–4pm · Thu, Dec 10 10am–4pm/, "the shelter is still open today (Wed noon), then Thursday");
    assert.match(html, new RegExp(`/admin/deliveries/${np}/print`));

    const print = await (await fetch(`${app.url}/admin/deliveries/${np}/print`)).text();
    assert.match(print, /coats/);
    assert.match(print, /Received by: _+/);
    assert.match(print, /Fills this need/);

    await post(`${app.url}/admin/deliveries/${np}/out`);
    assert.equal(itemsOf("sim:d1")[0].status, "out_for_delivery");
    const need = store.get("needs", itemsOf("sim:d1")[0].need_id);
    const received = need.qty_received;

    await post(`${app.url}/admin/deliveries/${np}/delivered`);
    assert.equal(itemsOf("sim:d1")[0].status, "delivered");
    assert.equal(itemsOf("sim:d2")[0].status, "delivered");
    const qty = itemsOf("sim:d1")[0].quantity + itemsOf("sim:d2")[0].quantity;
    assert.equal(store.get("needs", need.id).qty_received, received + qty);
    assert.match(outboxTo("sim:d1").at(-1), /just arrived at .*Thank you, neighbor/);

    const csv = await (await fetch(`${app.url}/admin/export.csv`)).text();
    assert.match(csv.split("\n")[0], /size,.*handoff,pledged_at,picked_up_at,at_hub_at,out_for_delivery_at,delivered_at/);
    html = await (await fetch(`${app.url}/admin/deliveries`)).text();
    assert.match(html, /Nothing waiting at your place/);
  } finally {
    app.close();
  }
});

test("a nonprofit declining an item at the hub releases the pledge", async () => {
  await bookedRun();
  const item = itemsOf("sim:d1")[0];
  store.update("items", item.id, { status: "at_hub" });
  const before = store.get("needs", item.need_id).qty_pledged;
  const app = serve();
  try {
    await post(`${app.url}/admin/items/${item.id}/declined`, { reason: "the nonprofit couldn't use it" });
  } finally {
    app.close();
  }
  assert.equal(store.get("items", item.id).status, "declined");
  assert.equal(store.get("needs", item.need_id).qty_pledged, before - item.quantity);
});

// --- 8. Quiet drop-off pledges ------------------------------------------------

const { sweep, EXPIRED_TEXT } = await import("../src/sweep.js");

async function dropoffPledge(phone) {
  await say(phone, "11215");
  await say(phone, "2 kids winter coats, good");
  const r = await say(phone, "2");
  assert.match(r, /Here's where to bring it/);
  return itemsOf(phone)[0];
}
const at = (iso) => new Date(iso);

test("a quiet drop-off pledge gets one reminder at 2 days and expires at 7", async () => {
  const item = await dropoffPledge("sim:q1");
  const need = store.get("needs", item.need_id);
  const pledged = need.qty_pledged;

  assert.deepEqual(sweep(store, at("2026-12-11T16:59:00Z")), [], "not yet 2 days");
  let out = sweep(store, at("2026-12-11T17:00:00Z"));
  assert.equal(out.length, 1);
  assert.match(out[0].text, /friendly reminder/);
  assert.match(out[0].text, /Hours:/);
  assert.match(out[0].text, /📍/);
  assert.deepEqual(sweep(store, at("2026-12-12T17:00:00Z")), [], "the reminder only goes once");

  out = sweep(store, at("2026-12-16T17:00:00Z"));
  assert.deepEqual(out.map((m) => m.text), [EXPIRED_TEXT]);
  assert.equal(store.get("items", item.id).status, "pledge_expired");
  assert.equal(store.get("needs", need.id).qty_pledged, pledged - item.quantity, "the pledge is released");
  assert.ok(store.get("items", item.id).expired_notice_at);
  assert.notEqual(stateOf("sim:q1"), "dropoff_pledged");
  assert.deepEqual(sweep(store, at("2026-12-20T17:00:00Z")), [], "the expiry text only goes once");
});

test("DONE before the sweep means no reminder, and opted-out donors get no texts", async () => {
  await dropoffPledge("sim:q2");
  await say("sim:q2", "DONE");
  assert.deepEqual(sweep(store, at("2026-12-20T17:00:00Z")), []);

  const item = await dropoffPledge("sim:q3");
  await say("sim:q3", "STOP");
  assert.deepEqual(sweep(store, at("2026-12-11T18:00:00Z")), []);
  assert.deepEqual(sweep(store, at("2026-12-17T18:00:00Z")), []);
  assert.equal(store.get("items", item.id).status, "pledge_expired", "still released so the need reopens");
});

test("the admin page runs the sweep and shows drop-offs expected this week", async () => {
  await dropoffPledge("sim:q4");
  const app = serve();
  try {
    let html = await (await fetch(`${app.url}/admin`)).text();
    assert.match(html, /Drop-offs expected this week/);
    assert.match(html, /<td>1<\/td><td>2<\/td><td>0<\/td>/);
    setNow("2026-12-11T18:00:00Z");
    html = await (await fetch(`${app.url}/admin`)).text();
    assert.match(outboxTo("sim:q4").at(-1), /friendly reminder/);
    assert.match(html, /<td>1<\/td><td>2<\/td><td>1<\/td>/);
  } finally {
    app.close();
  }
});

// --- First name ----------------------------------------------------------------

test("the first name is asked once, only after there's something we can take", async () => {
  await say("sim:n1", "11215");
  let r = await say("sim:n1", "a mattress");
  assert.doesNotMatch(r, /first name/, "nothing we can take yet: don't ask");
  r = await say("sim:n1", "2 kids winter coats, good");
  assert.match(r, /What's your first name\?/);
  assert.equal(stateOf("sim:n1"), "awaiting_name");
  r = await say("sim:n1", "My name is maria");
  assert.match(r, /^Thanks, Maria!\n\nHow should it get there/);
  assert.equal(store.find("donors", (d) => d.phone === "sim:n1").name, "Maria");

  await say("sim:n1", "2");
  r = await say("sim:n1", "box of kids books like new");
  assert.doesNotMatch(r, /first name/, "never asked twice");
  assert.match(r, /How should it get there/);
});

test("answering 1 or 2 instead of a name skips it, and isn't asked again", async () => {
  await say("sim:n2", "11215");
  await say("sim:n2", "2 kids winter coats, good");
  const r = await say("sim:n2", "1");
  assert.match(r, /street address/);
  await say("sim:n2", "412 5th Ave");
  await say("sim:n2", "1");
  assert.equal(itemsOf("sim:n2")[0].status, "pickup_scheduled");
  await say("sim:n2", "NEW");
  assert.doesNotMatch(await say("sim:n2", "box of kids books like new"), /first name/);
});

test("SKIP while we ask for a name skips the name, not a pickup", async () => {
  await say("sim:n3", "11215");
  await say("sim:n3", "2 kids winter coats, good");
  const r = await say("sim:n3", "SKIP");
  assert.match(r, /^No problem!\n\nHow should it get there/);
  assert.equal(store.find("donors", (d) => d.phone === "sim:n3").name_skipped, true);
});

test("another item instead of a name keeps both items and asks again after", async () => {
  await say("sim:n4", "11215");
  await say("sim:n4", "2 kids winter coats, good");
  const r = await say("sim:n4", "kids winter boots, good");
  assert.match(r, /first name/);
  assert.equal((await say("sim:n4", "zoe")).split("\n")[0], "Thanks, Zoe!");
  assert.equal(store.find("conversations", (c) => c.phone === "sim:n4").draft.matched_item_ids.length, 2);
});

test("the driver page shows the donor's first name", async () => {
  await say("sim:n5", "11215");
  await say("sim:n5", "2 kids winter coats, good");
  await say("sim:n5", "Priya");
  await say("sim:n5", "1");
  await say("sim:n5", "88 Berkeley Pl");
  await say("sim:n5", "1");
  const run = store.get("runs", itemsOf("sim:n5")[0].run_id);
  const app = serve();
  try {
    const html = await (await fetch(`${app.url}/driver/${run.id}/${run.token}`)).text();
    assert.match(html, /Priya/);
  } finally {
    app.close();
  }
});

test("the web form takes an optional first name", async () => {
  const app = serve();
  try {
    assert.match(await (await fetch(`${app.url}/give`)).text(), /name="first_name"/);
    await post(`${app.url}/give`, { first_name: "lee", phone: "917-555-0177", zip: "11215", description: "2 kids winter coats", condition: "good", delivery: "dropoff" });
  } finally {
    app.close();
  }
  assert.equal(store.find("donors", (d) => d.phone === "+19175550177").name, "Lee");
});

test("parseName keeps names and rejects items and replies", () => {
  const { parseName } = flow;
  assert.equal(parseName("it's ana"), "Ana");
  assert.equal(parseName("McKenzie"), "McKenzie");
  assert.equal(parseName("jean-luc"), "Jean-Luc");
  for (const no of ["kids winter coats", "1", "yes", "pickup", "2 coats", "sure thing"]) assert.equal(parseName(no), null, no);
});

// --- Pickup or drop-off: schedule and switching ----------------------------------

async function matched(phone, zip = "11215") {
  await say(phone, zip);
  await say(phone, zip === "10012" ? "box of kids books like new" : "2 kids winter coats, good");
  return say(phone, "SKIP"); // skip the name question
}

test("the choice says pickups are weekly on Saturday mornings and drop-off fits their hours", async () => {
  const r = await matched("sim:f1");
  assert.match(r, /1 = Stoop pickup\. We pick up once a week for now: Saturday mornings \(9am–12pm\), this week or next\./);
  assert.match(r, /2 = Drop it off yourself, whenever suits you during their hours \(Mon–Fri 10am–4pm\)\./);
  assert.match(r, /Text PICKUP or DROPOFF anytime to switch/);
  assert.match(await matched("sim:f2", "10012"), /once a week for now: Wednesdays \(10am–2pm\)/);
});

test("asking for another day explains the weekly pickup and offers drop-off", async () => {
  await matched("sim:f3");
  let r = await say("sim:f3", "can someone come sunday afternoon instead?");
  assert.match(r, /only happen once a week for now, on Saturday mornings/);
  assert.match(r, /reply 2/);
  assert.equal(stateOf("sim:f3"), "awaiting_delivery", "still waiting on the choice");
  assert.equal(itemsOf("sim:f3").length, 1, "not taken as a new item");
  r = await say("sim:f3", "not sure, which is easier?");
  assert.match(r, /choose this week or next/);
  r = await say("sim:f3", "I can't do saturdays");
  assert.match(r, /can't do other days/);
});

test("neither pickup date works → we ask what would, and DROPOFF still takes it", async () => {
  await matched("sim:f4");
  await say("sim:f4", "1");
  await say("sim:f4", "412 5th Ave");
  let r = await say("sim:f4", "neither works for me");
  assert.match(r, /What would work better for you\?/);
  r = await say("sim:f4", "DROPOFF");
  assert.match(r, /Here's where to bring it/);
  assert.equal(itemsOf("sim:f4")[0].status, "dropoff_pledged");
});

test("DROPOFF after booking moves the pickup to drop-off without double-pledging", async () => {
  await coatsReady("sim:f5");
  let r = await say("sim:f5", "1");
  assert.match(r, /DROPOFF to bring it yourself/);
  const item = itemsOf("sim:f5")[0];
  const pledged = store.get("needs", item.need_id).qty_pledged;
  r = await say("sim:f5", "dropoff");
  assert.match(r, /you're off the Sat, Dec 12 pickup/);
  assert.match(r, /Text PICKUP/);
  const after = store.get("items", item.id);
  assert.equal(after.status, "dropoff_pledged");
  assert.equal(after.run_id, null);
  assert.equal(store.get("needs", item.need_id).qty_pledged, pledged);
});

test("PICKUP after a drop-off pledge books a pickup and keeps the pledge count right", async () => {
  await matched("sim:f6");
  await say("sim:f6", "2");
  const item = itemsOf("sim:f6")[0];
  const pledged = store.get("needs", item.need_id).qty_pledged;
  let r = await say("sim:f6", "PICKUP");
  assert.match(r, /street address/);
  await say("sim:f6", "412 5th Ave");
  r = await say("sim:f6", "2");
  assert.match(r, /Sat, Dec 19 pickup/);
  assert.equal(store.get("items", item.id).status, "pickup_scheduled");
  assert.equal(store.get("needs", item.need_id).qty_pledged, pledged, "released then pledged again");
  // The drop-off reminder no longer applies.
  const { sweep } = await import("../src/sweep.js");
  assert.deepEqual(sweep(store, new Date("2026-12-12T17:00:00Z")), []);
});

test("PICKUP or DROPOFF with nothing to move says so", async () => {
  await say("sim:f7", "11215");
  assert.match(await say("sim:f7", "PICKUP"), /don't have anything waiting/);
  await coatsReady("sim:f8");
  await say("sim:f8", "1");
  assert.match(await say("sim:f8", "PICKUP"), /already on the Sat, Dec 12 pickup/);
});

test("a large item stays a drop-off when the donor texts PICKUP", async () => {
  await say("sim:f9", "11215");
  await say("sim:f9", "dresser, good condition");
  await say("sim:f9", "SKIP");
  await say("sim:f9", "2");
  assert.match(await say("sim:f9", "PICKUP"), /too big/);
  assert.equal(itemsOf("sim:f9")[0].status, "dropoff_pledged");
});

// --- 3 = Neither works ---------------------------------------------------------

test("the choice and the week question both offer 3 = neither works", async () => {
  const r = await matched("sim:o1");
  assert.match(r, /\n3 = Neither of these works for me\n/);
  await say("sim:o1", "1");
  assert.match(await say("sim:o1", "412 5th Ave"), /1 = Sat, Dec 12\n2 = Sat, Dec 19\n3 = Neither works\n/);
});

test("3 asks what would work, saves it for the coordinator, and keeps the match open", async () => {
  await matched("sim:o2");
  let r = await say("sim:o2", "3");
  assert.match(r, /What would work better for you\?/);
  assert.equal(stateOf("sim:o2"), "awaiting_availability");
  r = await say("sim:o2", "weekday evenings after 6, I'm on the 4th floor with no elevator");
  assert.match(r, /passed that along/);
  assert.match(r, /reply 1 for a pickup \(Saturday mornings \(9am–12pm\)\) or 2/);
  const item = itemsOf("sim:o2")[0];
  assert.equal(item.status, "matched");
  assert.match(item.availability_request, /weekday evenings/);
  assert.equal(stateOf("sim:o2"), "awaiting_delivery");

  // Coordinator sees it on the dashboard and marks it handled.
  const app = serve();
  try {
    let html = await (await fetch(`${app.url}/admin`)).text();
    assert.match(html, /Needs another option <span class="bad">\(1\)<\/span>/);
    assert.match(html, /weekday evenings after 6/);
    await post(`${app.url}/admin/donors/${donorId("sim:o2")}/availability-handled`);
    html = await (await fetch(`${app.url}/admin`)).text();
    assert.doesNotMatch(html, /weekday evenings after 6/);
  } finally {
    app.close();
  }

  // Plans changed: 2 still works.
  r = await say("sim:o2", "2");
  assert.match(r, /Here's where to bring it/);
});

test("'neither' works as a word, and from the pickup-week question too", async () => {
  await matched("sim:o3");
  assert.match(await say("sim:o3", "neither really"), /What would work better/);
  await say("sim:o3", "1"); // changed their mind
  await say("sim:o3", "412 5th Ave");
  assert.match(await say("sim:o3", "3"), /What would work better/);
  assert.match(await say("sim:o3", "PICKUP"), /street address|Which pickup works/);
});

test("3 straight from the name question skips the name", async () => {
  await say("sim:o4", "11215");
  await say("sim:o4", "2 kids winter coats, good");
  assert.match(await say("sim:o4", "3"), /What would work better/);
});

test("no volunteer features: no signup page, and donor texts don't promise a volunteer", async () => {
  const app = serve();
  try {
    assert.equal((await fetch(`${app.url}/volunteer`)).status, 404);
    assert.doesNotMatch(await (await fetch(`${app.url}/`)).text(), /href="\/volunteer"/);
    assert.doesNotMatch(await (await fetch(`${app.url}/admin`)).text(), /Ask drivers to confirm|Confirmed|Volunteers/);
  } finally {
    app.close();
  }
  await coatsReady("sim:solo");
  const log = store.find("conversations", (c) => c.phone === "sim:solo").log.map((m) => m.text).join("\n");
  assert.doesNotMatch(log, /volunteer/i);
});

test("one driver can do it all: Park Slope Saturday morning, UWS Saturday afternoon, SoHo Wednesday", async () => {
  assert.equal(zone("zone_bk").pickup_window, "Sat 9am–12pm");
  assert.equal(zone("zone_uws").pickup_window, "Sat 2pm–5pm");
  assert.equal(zone("zone_soho").pickup_window, "Wed 10am–2pm");
  assert.match(await matched("sim:t1", "10024"), /We pick up once a week for now: Saturday afternoons \(2pm–5pm\)/);
  const app = serve();
  try {
    const html = await (await fetch(`${app.url}/give`)).text();
    assert.match(html, /Saturday mornings in Park Slope \+ Prospect Heights; Saturday afternoons in Upper West Side; Wednesdays in SoHo/);
  } finally {
    app.close();
  }
});

test("an older data file moves the UWS window and its scheduled runs to the afternoon", async () => {
  store.update("zones", "zone_uws", { pickup_window: "Sat 10am–1pm" });
  for (const r of store.filter("runs", (x) => x.zone_id === "zone_uws")) store.update("runs", r.id, { window: "Sat 10am–1pm" });
  serve().close();
  assert.equal(zone("zone_uws").pickup_window, "Sat 2pm–5pm");
  assert.ok(store.filter("runs", (x) => x.zone_id === "zone_uws").every((r) => r.window === "Sat 2pm–5pm"));
});

test("home base: set on the dashboard, used for the route home, never shown to donors", async () => {
  const run = await bookedRun();
  const app = serve();
  try {
    let html = await (await fetch(`${app.url}/admin`)).text();
    assert.match(html, /Add it so the driver route ends at your place/);
    assert.match(html, /need a call before delivering/, "places by appointment or with unclear hours are flagged");
    await post(`${app.url}/admin/settings`, { home_address: "77 Home St, Brooklyn, NY" });
    html = await (await fetch(`${app.url}/driver/${run.id}/${run.token}`)).text();
    assert.match(html, /Take home/);
    assert.doesNotMatch(html, /Dropped off at home/, "nothing in the car yet");
    await post(`${app.url}/driver/${run.id}/${run.token}/stops/${donorId("sim:d1")}/picked_up`);
    html = await (await fetch(`${app.url}/driver/${run.id}/${run.token}`)).text();
    assert.match(html, /Dropped off at home/);
    assert.match(html, /77%20Home%20St/);
  } finally {
    app.close();
  }
  const texts = store.all("outbox").map((m) => m.text).join("\n") + store.all("conversations").flatMap((c) => c.log.map((m) => m.text)).join("\n");
  assert.doesNotMatch(texts, /77 Home St/);
});

test("an older data file loses the placeholder hub and gains receiving hours", async () => {
  store.update("zones", "zone_bk", { hub: { name: "PLACEHOLDER" }, delivery_model: "hub" });
  const np = store.all("nonprofits")[0];
  delete np.receiving_hours;
  serve().close();
  assert.equal(zone("zone_bk").hub, undefined);
  assert.equal(zone("zone_bk").delivery_model, undefined);
  assert.ok(Array.isArray(store.get("nonprofits", np.id).receiving_hours));
});
