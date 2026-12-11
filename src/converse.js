// Conversational layer: lets donors text however they like ("hey, 11215 here,
// got 2 coats my kid outgrew — can someone grab them sat?") while every action
// and every fact still comes from the scripted engine in flow.js.
//
// Claude reads the message, calls tools that drive the engine, then writes the
// SMS reply from the tool results. Guardrails:
//  - STOP/START/HELP/NEW never reach Claude (handled in flow.js).
//  - Tools check the conversation state before they act.
//  - Facts (addresses, hours, phones, emails, links, dates) only come from tool
//    results; if Claude's reply drops one of them, the scripted text is sent instead.
//  - Any API error falls back to the scripted engine, so donors always get an answer.
import Anthropic from "@anthropic-ai/sdk";
import { parseName } from "./names.js";

const MODEL = process.env.CLAUDE_CHAT_MODEL || process.env.CLAUDE_MODEL || "claude-opus-5-5";
const MAX_STEPS = 6;
const HISTORY = 16;

const STATE_WORDS = {
  start: "We don't have their zip code yet.",
  waitlist: "Their zip is outside the pilot; they're on the waitlist.",
  awaiting_item: "Ready for them to describe or photograph something to give.",
  done: "Their last donation is scheduled. Ready for a new item.",
  awaiting_followup: "We asked one follow-up question about the item(s) (condition/size); waiting for the answer.",
  awaiting_name: "Items are matched; we asked for their first name (optional). Next we'll ask pickup (1) or drop-off (2).",
  awaiting_availability: "Neither pickup nor drop-off works for them; we asked what would work better (a day, time, or kind of help) to pass to our coordinator.",
  awaiting_delivery: "Items are matched; waiting for them to choose volunteer pickup (1) or drop-off (2).",
  awaiting_address: "They chose pickup; waiting for their street address.",
  awaiting_missed_pickup: "Their driver came by and didn't find the items; waiting for them to choose next week's pickup (1) or drop-off (2).",
  awaiting_pickup_date: "We offered pickup dates (see pickup_date_options); waiting for them to pick 1 or 2.",
  dropoff_pledged: "They're dropping items off; waiting for them to say they've done it.",
};

const SYSTEM = (brand) => `You are the text-message assistant for ${brand}, a neighborhood giving service piloting in Park Slope and Prospect Heights (Brooklyn) and SoHo and the Upper West Side (Manhattan). People text us household items they would otherwise throw out. We match each item to a local nonprofit's current need or a nearby drop-off site; then a volunteer picks it up on the neighborhood's pickup day or the donor drops it off.

How to work:
- Use the tools for every action and every fact. Organization names, addresses, hours, phone numbers, emails, links, pickup dates and what a place accepts come only from tool results. Never guess them. If no tool result has the answer, say you're not sure and suggest calling the place, with its number if a tool gave one.
- Each action tool returns "reply": the scripted message for that step, which holds the facts. Reword it to fit what the donor actually said, but keep every fact and every choice in it.
- Something to give (words or a photo) → describe_items with the donor's own words (what, how many, condition, sizes). Photos in their latest message are passed along automatically. Call it even before you have a zip; the result will ask for one.
- A zip code → set_zip. If one message has a zip and an item, call set_zip first, then describe_items.
- Answering our condition/size question → answer_followup.
- Their first name, after we asked for it → save_name. If they'd rather not say, call save_name with an empty name; never press for it.
- Pickup or drop-off → choose_delivery. Volunteer pickups happen once a week for now, on the neighborhood's pickup day (pickup_day in get_details); we can't do other days or times yet. If a donor asks for another day, say so kindly and offer drop-off, which works any time during the place's hours.
- Neither pickup nor drop-off (or neither pickup date) works for them → none_of_these_work. Then what would work better (a day, a time, help carrying) → share_availability with their words. If one message says both ("neither, but weekday evenings are fine"), call both.
- Wants to change how it gets there after choosing ("can I drop it off instead?", "actually can someone pick it up?") → switch_delivery. Street address → save_address.
- Picking one of the pickup dates we offered ("the 19th works", "next week") → choose_pickup_date with its option number. Donors never choose a time of day: each neighborhood has one pickup window.
- The nonprofit we asked said yes or no, or the donor would rather not wait → nonprofit_replied.
- Their pickup won't be ready, or they want a later week → skip_pickup. They want to hand it over in person, or ask the driver to text first → request_handoff.
- After a missed pickup ("Your driver came by and didn't see it"), their choice → missed_pickup_choice.
- They've dropped it off → confirm_dropped_off. Wants to cancel and start fresh → start_over.
- Questions about where, when, hours, what a place takes, their pickup date → get_details.
- Asks us to stop texting → opt_out.
- If a tool returns an error, explain simply what you need from the donor instead.
- Restricted items (car seats, cribs, mattresses, big appliances, hazardous items): pass on the tool's explanation kindly.
- Off-topic questions: answer in a sentence if harmless, then steer back to giving. No legal, medical or financial advice.
- Never promise something no tool confirmed, e.g. that a nonprofit will take an item we're still asking about.
- Never repeat a donor's street address back unless they ask, and never mention other donors.

Writing:
- Plain SMS text. No markdown: no asterisks, no headings, no "-" bullets ("•" is fine).
- Warm, brief and neighborly. Usually under 320 characters. Go longer only to give drop-off details or the "ask them first" contact info.
- Copy every address, phone number, email, link, date and hours exactly as the tools gave them.
- When an item is matched, keep the "About" and "How it's used" lines (you may shorten them) and the 📍 drop-off address: donors give more when they know who the item helps.
- When offering pickup vs drop-off, make it clear they can reply 1 or 2, or just say which.
- End with at most one question.`;

const obj = (properties = {}, required = Object.keys(properties)) => ({ type: "object", properties, required, additionalProperties: false });

const TOOLS = [
  { name: "set_zip", description: "Save the donor's 5-digit zip code. Tells us their neighborhood, or puts them on the waitlist if it's outside the pilot.", input_schema: obj({ zip: { type: "string", description: "5-digit zip" } }) },
  { name: "describe_items", description: "Match item(s) the donor wants to give to a nonprofit or drop-off site. Creates the items. Photos from the latest message are included automatically.", input_schema: obj({ description: { type: "string", description: "The donor's own words about the item(s): what, how many, condition, sizes. Use \"(photo)\" if they only sent a photo." } }) },
  { name: "answer_followup", description: "Give the donor's answer to our follow-up question about the item(s) (condition, size).", input_schema: obj({ answer: { type: "string" } }) },
  { name: "save_name", description: "Save the donor's first name after we asked for it (empty string if they'd rather not say).", input_schema: obj({ name: { type: "string" } }) },
  { name: "none_of_these_work", description: "Neither a volunteer pickup nor a drop-off works for the donor, or neither of the pickup dates we offered (option 3).", input_schema: obj() },
  { name: "share_availability", description: "After none_of_these_work: what would work better for the donor, in their words, for our coordinator.", input_schema: obj({ what_would_work: { type: "string" } }) },
  { name: "switch_delivery", description: "Change how items get there after the donor already chose: move a scheduled pickup to drop-off, or a pledged drop-off onto a volunteer pickup.", input_schema: obj({ method: { type: "string", enum: ["pickup", "dropoff"] } }) },
  { name: "choose_delivery", description: "Donor chose how matched items get there: volunteer pickup or drop off themselves.", input_schema: obj({ method: { type: "string", enum: ["pickup", "dropoff"] } }) },
  { name: "choose_pickup_date", description: "Donor picked one of the pickup dates we offered: option 1 (the earlier date) or 2 (the later one).", input_schema: obj({ option: { type: "integer", enum: [1, 2] } }) },
  { name: "skip_pickup", description: "Move the donor's scheduled pickup to the next pickup that still has room (their items won't be ready, or they'll be away).", input_schema: obj() },
  { name: "request_handoff", description: "Donor wants to hand items to the driver in person: the driver will text when they're about 10 minutes away.", input_schema: obj() },
  { name: "missed_pickup_choice", description: "After the driver didn't find the donor's items: move them to the next pickup, or drop them off instead.", input_schema: obj({ choice: { type: "string", enum: ["next_pickup", "dropoff"] } }) },
  { name: "save_address", description: "Save the donor's street address (and apt #) for a volunteer pickup.", input_schema: obj({ address: { type: "string" } }) },
  { name: "nonprofit_replied", description: "For items where we told the donor to ask the nonprofit first: 'yes' if the nonprofit will take it; 'no' if they won't, or the donor would rather send it elsewhere.", input_schema: obj({ answer: { type: "string", enum: ["yes", "no"] } }) },
  { name: "confirm_dropped_off", description: "Donor says they've dropped off their items.", input_schema: obj() },
  { name: "start_over", description: "Cancel the item in progress and start fresh.", input_schema: obj() },
  { name: "get_details", description: "Look up the donor's open items and full details (address, hours, phone, email, what they take) for where each is going, plus pickup dates.", input_schema: obj() },
  { name: "opt_out", description: "Donor asked us to stop texting them.", input_schema: obj() },
].map((t) => ({ ...t, strict: true }));

const ACTION_TOOLS = new Set(TOOLS.map((t) => t.name).filter((n) => n !== "get_details"));

/**
 * @param {object} ctx
 * @param {import("./store.js").Store} ctx.store
 * @param {string} ctx.phone
 * @param {string} ctx.body  the donor's message
 * @param {{mediaType: string, data: string}[]} ctx.images
 * @param {(text: string, images?: any[]) => Promise<string>} ctx.step  run one scripted-engine step
 * @param {object} ctx.engine  helpers from flow.js (state, details, inquiries...)
 * @param {Anthropic} [ctx.client]
 */
export async function converse({ store, phone, body, images, step, engine, brand, client }) {
  const ran = []; // scripted replies from action tools this turn
  const exec = async (name, input) => {
    const out = await runTool(name, input, { store, phone, images, step, engine });
    if (ACTION_TOOLS.has(name) && out.reply) ran.push(out.reply);
    return out;
  };

  let text;
  try {
    text = await loop({ store, phone, body, images, engine, brand, client: client || new Anthropic(), exec });
  } catch (err) {
    console.error("[converse] Claude conversation failed:", err?.status ?? "", err?.message);
    // Nothing happened yet → let the scripted engine handle the message.
    if (!ran.length) return step(body, images);
    return ran.join("\n\n");
  }

  if (!text?.trim()) return ran.length ? ran.join("\n\n") : step(body, images);
  const missing = ran.flatMap(mustKeep).filter((tok) => !squash(text).includes(squash(tok)));
  if (missing.length) {
    console.warn("[converse] reply dropped facts, sending scripted text instead:", missing);
    return ran.join("\n\n");
  }
  return text.trim();
}

async function loop({ store, phone, body, images, engine, brand, client, exec }) {
  const messages = [...history(engine.log(phone)), { role: "user", content: latest(body, images) }];
  for (let i = 0; i < MAX_STEPS; i++) {
    const response = await client.beta.messages.create({
      model: MODEL,
      max_tokens: 4000,
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default", // if a safety classifier declines, the API re-runs on a fallback model
      output_config: { effort: "low" },
      system: [
        { type: "text", text: SYSTEM(brand), cache_control: { type: "ephemeral" } },
        { type: "text", text: situation(store, phone, engine) },
      ],
      tools: TOOLS,
      messages,
    });
    if (response.stop_reason === "refusal") throw new Error("refusal");
    const uses = response.content.filter((b) => b.type === "tool_use");
    if (response.stop_reason !== "tool_use" || !uses.length) {
      return response.content.filter((b) => b.type === "text").map((b) => b.text).join("\n");
    }
    messages.push({ role: "assistant", content: response.content });
    const results = [];
    for (const use of uses) { // in order: zip before item matters
      let out;
      try {
        out = await exec(use.name, use.input || {});
      } catch (err) {
        out = { error: `Tool failed: ${err.message}` };
      }
      results.push({ type: "tool_result", tool_use_id: use.id, content: JSON.stringify(out), ...(out.error ? { is_error: true } : {}) });
    }
    messages.push({ role: "user", content: results });
  }
  throw new Error("too many tool steps");
}

async function runTool(name, input, { store, phone, images, step, engine }) {
  const s = () => engine.state(phone);
  const done = async (text, imgs = []) => ({ reply: await step(text, imgs), state: s() });
  switch (name) {
    case "set_zip": {
      const zip = String(input.zip || "").match(/\b\d{5}\b/)?.[0];
      if (!zip) return { error: "That isn't a 5-digit zip code." };
      if (!["start", "waitlist"].includes(s())) {
        if (engine.busy(phone)) return { error: "They have an item in progress. Finish it or start_over before changing zip." };
        engine.setState(phone, "start");
      }
      return done(zip);
    }
    case "describe_items": {
      const text = String(input.description || "").replace(/^\(photo\)$/i, "");
      if (!text && !images.length) return { error: "No item description or photo." };
      engine.prepareForItem(phone); // leave a pending question cleanly (keeps matched items)
      return done(text, images);
    }
    case "answer_followup":
      if (s() !== "awaiting_followup") return { error: "We aren't waiting on a follow-up answer." };
      return done(String(input.answer || "good"));
    case "save_name": {
      if (s() !== "awaiting_name") return { error: "We only ask for a first name after they have an item we can take." };
      const name = String(input.name || "").trim();
      if (!name) return done("SKIP");
      if (!parseName(name)) return { error: "That doesn't look like a first name. Ask for just their first name, or save an empty name to skip." };
      return done(name);
    }
    case "none_of_these_work":
      if (!["awaiting_delivery", "awaiting_name", "awaiting_pickup_date"].includes(s())) return { error: "We haven't offered pickup or drop-off options yet." };
      return done("3");
    case "share_availability": {
      if (s() !== "awaiting_availability") return { error: "Only after they've told us neither option works (none_of_these_work)." };
      const text = String(input.what_would_work || "").trim();
      if (!text) return { error: "Ask what day, time or help would work for them." };
      return done(text);
    }
    case "switch_delivery": {
      const ready = ["awaiting_address", "awaiting_pickup_date", "awaiting_missed_pickup"].includes(s());
      if (!ready && !engine.hasScheduledPickup(phone) && !engine.hasPledgedDropoffs(phone)) {
        return { error: "Nothing is booked yet. If items are matched, use choose_delivery; otherwise ask what they'd like to give." };
      }
      return done(input.method === "pickup" ? "PICKUP" : "DROPOFF");
    }
    case "choose_delivery":
      // Answering pickup/drop-off while we wait on a name is fine: the name is optional.
      if (!["awaiting_delivery", "awaiting_name"].includes(s())) return { error: "No matched items are waiting for a pickup/drop-off choice." };
      return done(input.method === "pickup" ? "1" : "2");
    case "choose_pickup_date":
      if (s() !== "awaiting_pickup_date") return { error: "We haven't offered pickup dates yet. They need to choose pickup first." };
      return done(String(input.option === 2 ? 2 : 1));
    case "skip_pickup":
      if (!engine.hasScheduledPickup(phone)) return { error: "They have no pickup scheduled to move." };
      return done("SKIP");
    case "request_handoff":
      if (!engine.hasScheduledPickup(phone)) return { error: "They have no pickup scheduled, so there's nothing to hand over yet." };
      return done("HANDOFF");
    case "missed_pickup_choice":
      if (s() !== "awaiting_missed_pickup") return { error: "No missed pickup is waiting on their answer." };
      return done(input.choice === "dropoff" ? "2" : "1");
    case "save_address": {
      if (s() !== "awaiting_address") return { error: "We only take an address after they choose pickup." };
      const address = String(input.address || "").trim();
      if (address.length < 6) return { error: "Need a full street address (and apt #)." };
      return done(address);
    }
    case "nonprofit_replied": {
      const r = engine.resolveInquiries(phone, input.answer === "yes");
      return r ? { reply: r, state: s() } : { error: "There are no items waiting on a nonprofit's answer." };
    }
    case "confirm_dropped_off":
      if (!engine.hasPledgedDropoffs(phone)) return { error: "They have no drop-offs pending." };
      return done("DONE");
    case "start_over":
      return done("NEW");
    case "opt_out":
      return done("STOP");
    case "get_details":
      return engine.details(phone);
    default:
      return { error: `Unknown tool ${name}` };
  }
}

function situation(store, phone, engine) {
  const d = engine.details(phone);
  const today = new Date().toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", year: "numeric" });
  return [
    `Today is ${today}.`,
    `Donor zip: ${d.zip || "unknown"}${d.neighborhood ? ` (${d.neighborhood})` : ""}. Address on file: ${d.has_address ? "yes" : "no"}.`,
    `Conversation state: ${STATE_WORDS[d.state] || d.state}`,
    d.pickup_date_options ? `Pickup date options: ${d.pickup_date_options.map((o) => `${o.option} = ${o.date}`).join(", ")}` : null,
    d.open_items.length ? `Open items: ${d.open_items.map((i) => `${i.name} (${i.status}${i.going_to ? ` → ${i.going_to.name}` : ""})`).join("; ")}` : "No open items.",
  ].filter(Boolean).join("\n");
}

function history(log) {
  const prior = log.slice(0, -1).slice(-HISTORY); // last entry is the message we're answering
  const msgs = [];
  for (const e of prior) {
    const role = e.dir === "in" ? "user" : "assistant";
    const text = e.dir === "in" ? `${e.images ? `[sent ${e.images} photo(s)] ` : ""}${e.text || ""}`.trim() || "[empty]" : e.text;
    if (msgs.at(-1)?.role === role) msgs.at(-1).content += `\n\n${text}`;
    else msgs.push({ role, content: text });
  }
  while (msgs[0]?.role === "assistant") msgs.shift();
  return msgs;
}

function latest(body, images) {
  const content = images.slice(0, 4).map((img) => ({ type: "image", source: { type: "base64", media_type: img.mediaType, data: img.data } }));
  content.push({ type: "text", text: body || "[photo with no text]" });
  return content;
}

// Facts Claude must not drop from a scripted reply: links, phone numbers, emails.
function mustKeep(text) {
  return [
    ...(text.match(/https?:\/\/\S+/g) || []).map((u) => u.replace(/[.,)]+$/, "")),
    ...(text.match(/\(?\d{3}\)?[-.\s]?\d{3}-\d{4}/g) || []),
    ...(text.match(/[\w.+-]+@[\w-]+\.[\w.]+/g) || []).map((e) => e.replace(/\.$/, "")),
  ];
}

const squash = (s) => s.toLowerCase().replace(/[\s().-]/g, "");
