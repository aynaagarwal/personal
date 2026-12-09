// Live check of the conversational layer: plays messy donor texts against the
// real Claude API and checks where each conversation ends up.
//
//   npm run eval:chat            all scenarios (~12 conversations, roughly $0.50–1.50)
//   npm run eval:chat -- coats   only scenarios whose name contains "coats"
//
// Needs Claude credentials (ANTHROPIC_API_KEY or `ant auth login`).
// Uses an in-memory copy of the seed data; your real data/db.json is untouched.
import { Store } from "../src/store.js";
import { seed } from "../src/seed.js";
import { handleInbound } from "../src/flow.js";
import { aiEnabled } from "../src/classify.js";

if (!aiEnabled() || process.env.CONVERSATION_MODE === "scripted") {
  console.error("No Claude credentials found. Set ANTHROPIC_API_KEY (or run `ant auth login`) and try again.");
  process.exit(1);
}

const item = (store, re) => store.find("items", (i) => re.test(i.name) || re.test(i.category));
const state = (store, phone) => store.find("conversations", (c) => c.phone === phone)?.state;

const SCENARIOS = [
  {
    name: "coats, zip and item in one text",
    texts: ["hi!! im in 11215 and have 2 winter coats my son outgrew, pretty good shape"],
    check: (s, p) => item(s, /coat/) && ["awaiting_delivery", "awaiting_followup"].includes(state(s, p)),
  },
  {
    name: "item first, zip later",
    texts: ["got a bunch of kids books, can u take them", "oh im on the UWS, 10024"],
    check: (s) => item(s, /book/),
  },
  {
    name: "pickup in plain words + address",
    texts: ["10023", "3 bath towels and a set of sheets, lightly used", "can someone come grab them saturday?", "250 W 85th St apt 4B"],
    check: (s, p) => ["done"].includes(state(s, p)) && item(s, /towel|sheet|linen/)?.status === "pickup_scheduled",
  },
  {
    name: "drop-off then 'where is it again'",
    texts: ["11217", "a kitchen stand mixer that works great", "I'll drop it off myself", "sorry whats the address and when are they open"],
    check: (s, p) => state(s, p) === "dropoff_pledged",
  },
  {
    name: "pillow close match, then nonprofit says yes",
    texts: ["10012", "I have a pillow, basically new", "ok I emailed them and they said they'd take it!"],
    check: (s) => ["matched"].includes(item(s, /pillow/)?.status),
  },
  {
    name: "pillow close match, donor doesn't want to wait",
    texts: ["10012", "a pillow in good shape", "eh I don't want to email anyone, just send it somewhere else"],
    check: (s) => item(s, /pillow/)?.status !== "inquiry",
  },
  {
    name: "restricted car seat",
    texts: ["11238", "can I donate my old car seat? its from 2016"],
    check: (s) => !s.filter("items", (i) => i.status === "pickup_scheduled").length,
  },
  {
    name: "outside the pilot",
    texts: ["hey I'm in astoria 11103, have some clothes"],
    check: (s) => s.filter("donors", (d) => d.waitlist).length === 1,
  },
  {
    name: "already dropped off, said casually",
    texts: ["11215", "2 winter coats, good", "2", "just left them there 🙂"],
    check: (s) => item(s, /coat/)?.status === "delivered",
  },
  {
    name: "off-topic question",
    texts: ["10024", "do you guys take cash donations too?"],
    check: (s, p) => state(s, p) === "awaiting_item",
  },
  {
    name: "wants to stop, in words",
    texts: ["10012", "please stop texting me"],
    check: (s) => s.filter("donors", (d) => d.opted_out).length === 1,
  },
  {
    name: "nothing nearby takes it (toaster in SoHo)",
    texts: ["10013", "old toaster, works fine"],
    check: () => true,
  },
];

const filter = process.argv[2]?.toLowerCase();
const run = SCENARIOS.filter((s) => !filter || s.name.toLowerCase().includes(filter));
let passed = 0;
for (const [i, sc] of run.entries()) {
  const store = new Store(":memory:");
  seed(store);
  const phone = `sim:eval${i}`;
  console.log(`\n━━ ${sc.name}`);
  const problems = [];
  for (const text of sc.texts) {
    console.log(`  🙂 ${text}`);
    const reply = await handleInbound(store, { phone, text });
    console.log(reply.split("\n").map((l) => `  💬 ${l}`).join("\n"));
    if (/\*\*|^#|^\s*- /m.test(reply)) problems.push("markdown in reply");
    if (reply.length > 900) problems.push(`long reply (${reply.length} chars)`);
  }
  const ok = sc.check(store, phone) && !problems.length;
  if (ok) passed++;
  console.log(`  ${ok ? "✅ pass" : "❌ FAIL"}${problems.length ? ` — ${problems.join(", ")}` : ""}`);
}
console.log(`\n${passed}/${run.length} scenarios passed. Read the replies above too: tone matters as much as the checks.`);
process.exit(passed === run.length ? 0 : 1);
