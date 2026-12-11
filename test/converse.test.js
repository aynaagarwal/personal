// Tests for the conversational layer with a scripted stand-in for Claude, so
// they run offline and free. They check the plumbing: tools drive the engine,
// state checks hold, and the guardrails fall back to the scripted text.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";

process.env.OFFLINE_CLASSIFIER = "1";

const { Store } = await import("../src/store.js");
const { seed } = await import("../src/seed.js");
const { handleInbound, markNotFound } = await import("../src/flow.js");
const { setNow } = await import("../src/time.js");

let store;
beforeEach(() => {
  setNow("2026-12-09T17:00:00Z"); // Wed noon NY: pickups Sat Dec 12 and 19 are both open
  store = new Store(":memory:");
  seed(store);
});

/** A fake Anthropic client: each turn is a function (request) => response. */
function fakeClaude(turns) {
  const requests = [];
  return {
    requests,
    beta: {
      messages: {
        create: async (req) => {
          requests.push(structuredClone(req));
          const next = turns.shift();
          if (!next) throw new Error("fake Claude: no more turns");
          return next(req);
        },
      },
    },
  };
}
let n = 0;
const calls = (...uses) => () => ({ stop_reason: "tool_use", content: uses.map(([name, input]) => ({ type: "tool_use", id: `tu_${++n}`, name, input })) });
const says = (text) => () => ({ stop_reason: "end_turn", content: [{ type: "text", text }] });
const lastToolResults = (req) => req.messages.at(-1).content.map((c) => JSON.parse(c.content));
const say = (phone, text, client, images = []) => handleInbound(store, { phone, text, images }, { client });

test("one messy text: zip + item → both tools run, Claude's wording is sent", async () => {
  const claude = fakeClaude([
    calls(["set_zip", { zip: "11215" }], ["describe_items", { description: "2 winter coats my kid outgrew, good condition" }]),
    (req) => {
      const [zip, items] = lastToolResults(req);
      assert.match(zip.reply, /Park Slope/);
      assert.equal(items.state, "awaiting_name");
      return says("Thanks, neighbor! The Family Shelter needs those coats. What's your first name?")();
    },
  ]);
  const reply = await say("sim:1", "hey!! 11215 here, got 2 winter coats my kid outgrew, good condition", claude);
  assert.match(reply, /first name/);
  const items = store.filter("items", () => true);
  assert.equal(items.length, 1);
  assert.equal(items[0].category, "coats_winter");
  assert.equal(store.find("conversations", (c) => c.phone === "sim:1").state, "awaiting_name");
  // the system prompt carries the donor's situation; tools are strict
  assert.ok(claude.requests[0].tools.every((t) => t.strict));
  assert.match(claude.requests[0].system[1].text, /don't have their zip/);
});

test("state checks: choosing pickup before anything is matched is refused", async () => {
  const claude = fakeClaude([
    calls(["choose_delivery", { method: "pickup" }]),
    (req) => {
      const [r] = lastToolResults(req);
      assert.match(r.error, /No matched items/);
      assert.equal(req.messages.at(-1).content[0].is_error, true);
      return says("Happy to arrange a pickup! First, what would you like to give?")();
    },
  ]);
  const reply = await say("sim:2", "can someone come pick up?", claude);
  assert.match(reply, /what would you like to give/);
});

test("guardrail: if Claude's reply drops the email link, the scripted text is sent", async () => {
  // pillow in SoHo → close match: ask-first message with phone, email and link
  await say("sim:3", "10012", null);
  const claude = fakeClaude([
    calls(["describe_items", { description: "pillow, good condition" }]),
    says("They might take it — ask them first!"),
  ]);
  const reply = await say("sim:3", "i have a pillow, good condition", claude);
  assert.match(reply, /\/ask\/itm_/);
  assert.match(reply, /Ask them first/);
});

test("Claude API error before any action → scripted engine answers", async () => {
  const claude = fakeClaude([() => { throw Object.assign(new Error("overloaded"), { status: 529 }); }]);
  const reply = await say("sim:4", "11238", claude);
  assert.match(reply, /Prospect Heights|Welcome/);
});

test("STOP never reaches Claude", async () => {
  const claude = fakeClaude([]);
  const reply = await say("sim:5", "STOP", claude);
  assert.match(reply, /unsubscribed/);
  assert.equal(claude.requests.length, 0);
});

test("get_details gives facts for questions like 'what are their hours?'", async () => {
  await say("sim:6", "11215", null);
  await say("sim:6", "2 winter coats, good", null);
  await say("sim:6", "2", null); // drop-off
  const claude = fakeClaude([
    calls(["get_details", {}]),
    (req) => {
      const [d] = lastToolResults(req);
      const item = d.open_items[0];
      assert.equal(item.status, "dropoff_pledged");
      assert.ok(item.going_to.name);
      return says(`They're at ${item.going_to.address}.`)();
    },
  ]);
  const reply = await say("sim:6", "wait where do i bring them again", claude);
  assert.match(reply, /They're at/);
  // history passed to Claude alternates roles and starts with the donor
  const msgs = claude.requests[0].messages;
  assert.equal(msgs[0].role, "user");
  for (let i = 1; i < msgs.length; i++) assert.notEqual(msgs[i].role, msgs[i - 1].role);
});

test("nonprofit said yes, in the donor's own words", async () => {
  await say("sim:7", "10012", null);
  await say("sim:7", "pillow, good condition", null);
  const claude = fakeClaude([
    calls(["nonprofit_replied", { answer: "yes" }]),
    (req) => says(lastToolResults(req)[0].reply)(),
  ]);
  const reply = await say("sim:7", "just heard back, they'd love it!", claude);
  assert.match(reply, /will take your/);
  assert.equal(store.find("items", (i) => i.name.includes("pillow")).status, "matched");
});

test("CONVERSATION_MODE=scripted skips Claude", async () => {
  const claude = fakeClaude([]);
  const reply = await handleInbound(store, { phone: "sim:8", text: "10024" }, { client: claude, mode: "scripted" });
  assert.match(reply, /Upper West Side/);
  assert.equal(claude.requests.length, 0);
});

// --- Pickup-coordination tools: each is gated by state, like the others ---

/** Scripted (no Claude) steps up to a booked or offered pickup. */
async function toDateChoice(phone) {
  await say(phone, "11215", null);
  await say(phone, "2 kids winter coats, good", null);
  await say(phone, "1", null);
  return say(phone, "412 5th Ave Apt 2", null);
}
const stateOf = (phone) => store.find("conversations", (c) => c.phone === phone).state;
const toolError = (claude, i = 0) => JSON.parse(claude.requests[1].messages.at(-1).content[i].content).error;

test("choose_pickup_date only works once dates are offered", async () => {
  await say("sim:g1", "11215", null);
  let claude = fakeClaude([calls(["choose_pickup_date", { option: 2 }]), says("Let's find your item first!")]);
  await say("sim:g1", "next week works", claude);
  assert.match(toolError(claude), /haven't offered pickup dates/);

  assert.match(await toDateChoice("sim:g2"), /Which pickup works\?/);
  claude = fakeClaude([calls(["choose_pickup_date", { option: 2 }]), (req) => says(JSON.parse(req.messages.at(-1).content[0].content).reply)()]);
  const reply = await say("sim:g2", "the 19th please", claude);
  assert.match(reply, /Sat, Dec 19/);
  const item = store.find("items", (i) => i.status === "pickup_scheduled");
  assert.equal(store.get("runs", item.run_id).date, "2026-12-19");
});

test("skip_pickup and request_handoff need a scheduled pickup", async () => {
  await say("sim:g3", "11215", null);
  const claude = fakeClaude([calls(["skip_pickup", {}], ["request_handoff", {}]), says("You don't have a pickup yet.")]);
  await say("sim:g3", "can we do next week and I'll hand it to you", claude);
  assert.match(toolError(claude, 0), /no pickup scheduled to move/);
  assert.match(toolError(claude, 1), /nothing to hand over/);

  await toDateChoice("sim:g4");
  await say("sim:g4", "1", null); // Sat Dec 12
  const ok = fakeClaude([calls(["skip_pickup", {}], ["request_handoff", {}]), says("Done: moved to Dec 19, and your driver will text when close.")]);
  await say("sim:g4", "won't be ready, also I'd like to hand it over", ok);
  const results = ok.requests[1].messages.at(-1).content.map((c) => JSON.parse(c.content));
  assert.match(results[0].reply, /moved to the Sat, Dec 19 pickup/);
  assert.match(results[1].reply, /hand it over in person/);
  const item = store.find("items", (i) => i.status === "pickup_scheduled");
  assert.equal(store.get("runs", item.run_id).date, "2026-12-19");
  assert.equal(item.handoff, true);
});

test("missed_pickup_choice only works after the driver marked Not found", async () => {
  await toDateChoice("sim:g5");
  await say("sim:g5", "1", null);
  let claude = fakeClaude([calls(["missed_pickup_choice", { choice: "next_pickup" }]), says("Your pickup is still on for Saturday.")]);
  await say("sim:g5", "move me to next week", claude);
  assert.match(toolError(claude), /No missed pickup/);

  const item = store.find("items", (i) => i.status === "pickup_scheduled");
  markNotFound(store, item.run_id, item.donor_id);
  assert.equal(stateOf("sim:g5"), "awaiting_missed_pickup");
  claude = fakeClaude([calls(["missed_pickup_choice", { choice: "dropoff" }]), (req) => says(JSON.parse(req.messages.at(-1).content[0].content).reply)()]);
  const reply = await say("sim:g5", "I'll just bring it myself", claude);
  assert.match(reply, /Here's where to bring it/);
  assert.equal(store.get("items", item.id).status, "dropoff_pledged");
});

test("SKIP and HANDOFF texts skip Claude, like STOP and HELP", async () => {
  await toDateChoice("sim:g6");
  await say("sim:g6", "1", null);
  const claude = fakeClaude([]); // would throw if called
  assert.match(await say("sim:g6", "SKIP", claude), /moved to the Sat, Dec 19 pickup/);
  assert.match(await say("sim:g6", "HANDOFF", claude), /hand it over in person/);
  assert.equal(claude.requests.length, 0);
});

test("save_name only works once we've asked, and an empty name skips it", async () => {
  await say("sim:g7", "11215", null);
  let claude = fakeClaude([calls(["save_name", { name: "Ana" }]), says("What would you like to give?")]);
  await say("sim:g7", "I'm Ana", claude);
  assert.match(toolError(claude), /only ask for a first name/);

  await say("sim:g7", "2 kids winter coats, good", null);
  assert.equal(stateOf("sim:g7"), "awaiting_name");
  claude = fakeClaude([calls(["save_name", { name: "" }]), (req) => says(JSON.parse(req.messages.at(-1).content[0].content).reply)()]);
  assert.match(await say("sim:g7", "eh, I'd rather not say", claude), /How should it get there/);
  assert.equal(store.find("donors", (d) => d.phone === "sim:g7").name_skipped, true);
});

test("choose_delivery works while we wait on a name (the name is optional)", async () => {
  await say("sim:g8", "11215", null);
  await say("sim:g8", "2 kids winter coats, good", null);
  const claude = fakeClaude([calls(["choose_delivery", { method: "dropoff" }]), (req) => says(JSON.parse(req.messages.at(-1).content[0].content).reply)()]);
  assert.match(await say("sim:g8", "I'll just drop them off", claude), /Here's where to bring it/);
});

test("switch_delivery needs something booked, then moves a pickup to drop-off", async () => {
  await say("sim:g9", "11215", null);
  let claude = fakeClaude([calls(["switch_delivery", { method: "dropoff" }]), says("What would you like to give?")]);
  await say("sim:g9", "actually I'll drop it off", claude);
  assert.match(toolError(claude), /Nothing is booked yet/);

  await toDateChoice("sim:g9");
  await say("sim:g9", "1", null);
  claude = fakeClaude([calls(["switch_delivery", { method: "dropoff" }]), (req) => says(JSON.parse(req.messages.at(-1).content[0].content).reply)()]);
  assert.match(await say("sim:g9", "something came up saturday, can I just bring them in?", claude), /Here's where to bring it/);
  assert.equal(store.find("items", (i) => i.donor_id).status, "dropoff_pledged");
});

test("none_of_these_work and share_availability are gated by state", async () => {
  await say("sim:h1", "11215", null);
  let claude = fakeClaude([calls(["none_of_these_work", {}], ["share_availability", { what_would_work: "sunday" }]), says("What would you like to give?")]);
  await say("sim:h1", "none of that works", claude);
  assert.match(toolError(claude, 0), /haven't offered/);
  assert.match(toolError(claude, 1), /Only after/);

  await say("sim:h1", "2 kids winter coats, good", null);
  claude = fakeClaude([calls(["none_of_these_work", {}], ["share_availability", { what_would_work: "weekday evenings" }]), says("Thanks! We've passed that along.")]);
  await say("sim:h1", "neither, but weekday evenings are fine", claude);
  const item = store.find("items", (i) => i.donor_id);
  assert.equal(item.availability_request, "weekday evenings");
  assert.equal(stateOf("sim:h1"), "awaiting_delivery");
});
