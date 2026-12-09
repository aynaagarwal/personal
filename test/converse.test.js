// Tests for the conversational layer with a scripted stand-in for Claude, so
// they run offline and free. They check the plumbing: tools drive the engine,
// state checks hold, and the guardrails fall back to the scripted text.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";

process.env.OFFLINE_CLASSIFIER = "1";

const { Store } = await import("../src/store.js");
const { seed } = await import("../src/seed.js");
const { handleInbound } = await import("../src/flow.js");

let store;
beforeEach(() => {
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
      assert.equal(items.state, "awaiting_delivery");
      return says("Thanks, neighbor! The Family Shelter needs those coats. Reply 1 for a volunteer pickup Sat 9am–12pm, or 2 to drop them off.")();
    },
  ]);
  const reply = await say("sim:1", "hey!! 11215 here, got 2 winter coats my kid outgrew, good condition", claude);
  assert.match(reply, /Reply 1/);
  const items = store.filter("items", () => true);
  assert.equal(items.length, 1);
  assert.equal(items[0].category, "coats_winter");
  assert.equal(store.find("conversations", (c) => c.phone === "sim:1").state, "awaiting_delivery");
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
