// The donor conversation, as a small state machine. Same logic serves the
// real SMS webhook (Twilio), the in-browser SMS simulator and tests.
//
//   start ──zip──▶ awaiting_item ──photo/text──▶ (awaiting_followup) ──▶ awaiting_delivery
//        ▲                                                                   │ 1=pickup            │ 2=drop-off
//        │                                                  (awaiting_address)                 dropoff_pledged
//        │                                                  (awaiting_pickup_date: 1=this week, 2=next)  │
//        └──────────────── any new photo/text starts another item ◀─────── done ◀───────────────────┘
import { Store, normalizeZip, zoneForZip } from "./store.js";
import { classify, aiEnabled, guessSize, sizeFromWords } from "./classify.js";
import { converse } from "./converse.js";
import { matchItem, inquiryEmail, fallbackFor } from "./match.js";
import { eligibleRuns, unitsFor } from "./runs.js";
import { fmtDate, now } from "./time.js";
import { volunteerReply } from "./volunteers.js";
import { parseName, SKIP_NAME } from "./names.js";
import { sendSms } from "./sms.js";
import { CATEGORIES } from "./categories.js";
import { NO_FALLBACK_TEXT } from "./dropoff_sites.js";

export const BRAND = process.env.BRAND_NAME || "Giving Loop";
const MAX_ITEMS = 3;

function getConversation(store, phone) {
  let convo = store.find("conversations", (c) => c.phone === phone);
  if (!convo) convo = store.insert("conversations", { phone, state: "start", draft: null, pending_text: null, log: [] }, "cnv");
  return convo;
}

function getDonor(store, phone) {
  let donor = store.find("donors", (d) => d.phone === phone);
  if (!donor) donor = store.insert("donors", { phone, zip: null, zone_id: null, address: null, opted_out: false, waitlist: false, donations: 0 }, "dnr");
  return donor;
}

function setState(store, convo, state, extra = {}) {
  store.update("conversations", convo.id, { state, ...extra });
}

/** The first run a donor can still book in this zone (signup cutoff not passed, room left), or null. */
export function nextRun(store, zone, { units = 1, donorId = null } = {}) {
  return eligibleRuns(store, zone, { units, donorId, limit: 1 })[0] || null;
}

/**
 * Handle one inbound message.
 * @param {Store} store
 * @param {{phone: string, text?: string, images?: {mediaType: string, data: string}[]}} msg
 * @returns {Promise<string>} the reply to send back
 */
export async function handleInbound(store, { phone, text = "", images = [] }, { client, mode = process.env.CONVERSATION_MODE } = {}) {
  const convo = getConversation(store, phone);
  getDonor(store, phone);
  const body = String(text || "").trim();
  const cmd = body.toUpperCase();
  convo.log.push({ dir: "in", text: body, images: images.length, at: new Date().toISOString() });

  const step = (t, imgs = []) => {
    const t2 = String(t || "").trim();
    return route(store, getConversation(store, phone), getDonor(store, phone), t2, t2.toUpperCase(), imgs);
  };
  // Keywords carriers and regulators expect to behave exactly the same every time.
  const keyword = ["STOP", "UNSUBSCRIBE", "CANCEL", "QUIT", "START", "UNSTOP", "HELP", "?", "NEW", "RESTART"].includes(cmd);
  // A driver answering "confirm your pickup?" or a backup request comes before the donor flow.
  const vol = keyword ? null : volunteerReply(store, phone, body);
  if (vol) {
    for (const n of vol.notices) await sendSms(store, n.phone, n.text, { kind: "volunteer" });
    convo.log.push({ dir: "out", text: vol.reply, at: new Date().toISOString() });
    store.save();
    return vol.reply;
  }
  // One-word pickup commands from our own texts go straight to the script too.
  const command = ["SKIP", "HANDOFF", "PICKUP", "PICK UP", "DROPOFF", "DROP OFF", "DROP-OFF"].includes(cmd);
  const useClaude = mode !== "scripted" && (client || aiEnabled()) && !keyword && !command;
  const reply = useClaude
    ? await converse({ store, phone, body, images, step, engine: engineFor(store), brand: BRAND, client })
    : await step(body, images);

  convo.log.push({ dir: "out", text: reply, at: new Date().toISOString() });
  store.save();
  return reply;
}

const OPEN = ["matched", "inquiry", "pickup_scheduled", "dropoff_pledged", "picked_up", "not_found", "at_hub", "out_for_delivery"];

/** What the conversational layer may read and do, keyed by phone. */
function engineFor(store) {
  const convo = (phone) => getConversation(store, phone);
  const donor = (phone) => getDonor(store, phone);
  return {
    log: (phone) => convo(phone).log,
    state: (phone) => convo(phone).state,
    setState: (phone, state) => setState(store, convo(phone), state, { draft: null, pending_text: null, pending_images: [] }),
    busy: (phone) => ["awaiting_followup", "awaiting_name", "awaiting_availability", "awaiting_delivery", "awaiting_address", "awaiting_pickup_date", "awaiting_missed_pickup"].includes(convo(phone).state),
    /** A new item arrived while we were waiting on a question: drop the question, keep matched items. */
    prepareForItem(phone) {
      const c = convo(phone);
      if (!["awaiting_followup", "awaiting_name", "awaiting_availability", "awaiting_address", "awaiting_pickup_date"].includes(c.state)) return;
      const ids = c.draft?.matched_item_ids || [];
      setState(store, c, ids.length ? "awaiting_delivery" : "awaiting_item", { draft: ids.length ? { matched_item_ids: ids } : null });
    },
    resolveInquiries(phone, yes) {
      const d = donor(phone);
      const items = store.filter("items", (i) => i.donor_id === d.id && i.status === "inquiry");
      if (!items.length) return null;
      return yes ? confirmInquiries(store, convo(phone), d, items) : rerouteInquiries(store, convo(phone), d, items);
    },
    hasScheduledPickup: (phone) => scheduledPickups(store, donor(phone)).length > 0,
    hasPledgedDropoffs: (phone) => store.filter("items", (i) => i.donor_id === donor(phone).id && i.status === "dropoff_pledged").length > 0,
    details(phone) {
      const d = donor(phone);
      const c = convo(phone);
      const zone = d.zone_id ? store.get("zones", d.zone_id) : null;
      const open = store.filter("items", (i) => i.donor_id === d.id && OPEN.includes(i.status));
      return {
        state: c.state,
        pickup_date_options: c.state === "awaiting_pickup_date"
          ? (c.draft?.run_options || []).map((id, i) => ({ option: i + 1, date: fmtDate(store.get("runs", id).date) }))
          : null,
        zip: d.zip,
        neighborhood: zone?.name || null,
        pickup_day: zone ? zone.pickup_window : null,
        has_address: Boolean(d.address),
        first_name: d.name || null,
        open_items: open.map((i) => {
          const np = i.nonprofit_id ? store.get("nonprofits", i.nonprofit_id) : null;
          const run = i.run_id ? store.get("runs", i.run_id) : null;
          const need = i.need_id ? store.get("needs", i.need_id) : null;
          return {
            name: i.name,
            quantity: i.quantity,
            status: i.status,
            for_need: need?.title || null,
            pickup: run ? { date: fmtDate(run.date), window: run.window } : null,
            ask_first_link: i.status === "inquiry" ? `${publicUrl()}/ask/${i.id}` : null,
            going_to: np && {
              name: np.name, about: np.about || null, how_donations_are_used: np.use || null, address: np.address || null, dropoff_hours: np.dropoff_hours || null,
              phone: np.phone || null, email: np.email || null, website: np.website || null,
              how: np.how || null, takes: np.takes || null, not_accepted: np.not_accepted || null,
            },
          };
        }),
      };
    },
  };
}

async function route(store, convo, donor, body, cmd, images) {
  // --- global keywords ---
  if (["STOP", "UNSUBSCRIBE", "CANCEL", "QUIT"].includes(cmd)) {
    store.update("donors", donor.id, { opted_out: true });
    return `You're unsubscribed from ${BRAND}. Text START anytime to come back.`;
  }
  if (cmd === "START" || cmd === "UNSTOP") store.update("donors", donor.id, { opted_out: false });
  if (cmd === "HELP" || cmd === "?") {
    return `${BRAND}: text a photo of something you'd like to give and we'll find a neighborhood nonprofit that needs it. Reply NEW to start over, STOP to opt out.`;
  }
  if (cmd === "NEW" || cmd === "RESTART") {
    setState(store, convo, donor.zone_id ? "awaiting_item" : "start", { draft: null, pending_text: null });
    return donor.zone_id ? "Fresh start! Send a photo (or a quick description) of what you'd like to give." : "Fresh start! What's your zip code?";
  }

  // PICKUP / DROPOFF switch how items get there, before or after booking.
  const sw = /^(PICK[ -]?UP|DROP[ -]?OFF)$/.test(cmd) ? (cmd.startsWith("PICK") ? "pickup" : "dropoff") : null;
  if (sw && !["awaiting_delivery", "awaiting_name", "awaiting_availability"].includes(convo.state)) return switchDelivery(store, convo, donor, sw);

  // While we're asking for a first name, SKIP means "skip the name".
  if (cmd === "SKIP" && convo.state !== "awaiting_name") return skipPickup(store, convo, donor);
  if (cmd === "HANDOFF" || cmd === "HAND OFF") return requestHandoff(store, donor);

  // Replies about items we asked a nonprofit about ("close" matches)
  const inquiries = store.filter("items", (i) => i.donor_id === donor.id && i.status === "inquiry");
  if (inquiries.length && !["awaiting_followup", "awaiting_name", "awaiting_availability", "awaiting_address", "awaiting_pickup_date", "awaiting_missed_pickup"].includes(convo.state)) {
    if (/^(yes|y|yep|yeah|they said yes)\b/i.test(body)) return confirmInquiries(store, convo, donor, inquiries);
    if (/^(other|no|nope|they said no)\b/i.test(body)) return rerouteInquiries(store, convo, donor, inquiries);
  }

  const hasItemContent = images.length > 0 || (body && !normalizeZip(body) && !/^(hi|hello|hey|yes|no|ok|thanks?|thank you|\d{1,2})\W*$/i.test(body));

  switch (convo.state) {
    case "start":
    case "waitlist": {
      const zip = normalizeZip(body);
      if (!zip) {
        // Keep whatever they sent so we don't make them send it twice.
        if (hasItemContent) setState(store, convo, "start", { pending_text: body || null, pending_images: images });
        return `Hi! 👋 This is ${BRAND} — we get your still-good stuff to neighbors who need it. What's your zip code?`;
      }
      const zone = zoneForZip(store, zip);
      store.update("donors", donor.id, { zip, zone_id: zone?.id || null });
      if (!zone) {
        store.update("donors", donor.id, { waitlist: true });
        setState(store, convo, "waitlist");
        return `Thanks! We're piloting in Park Slope, Prospect Heights, SoHo & the Upper West Side right now. We'll text you as soon as we launch near ${zip}. 💛`;
      }
      const pendingText = convo.pending_text;
      const pendingImages = convo.pending_images || [];
      setState(store, convo, "awaiting_item", { pending_text: null, pending_images: [] });
      if (pendingText || pendingImages.length) {
        return intake(store, convo, donor, zone, pendingText || "", pendingImages);
      }
      return `Welcome, ${zone.name} neighbor! Send a photo (or a quick description) of what you'd like to give.`;
    }

    case "awaiting_item":
    case "done": {
      if (cmd === "DONE") return confirmDropoff(store, convo, donor);
      const zone = store.get("zones", donor.zone_id);
      if (!hasItemContent) return "Send a photo (or a quick description) of what you'd like to give and we'll find it a home.";
      return intake(store, convo, donor, zone, body, images);
    }

    case "awaiting_followup": {
      const zone = store.get("zones", donor.zone_id);
      if (images.length) return intake(store, convo, donor, zone, body, images); // they sent a new item instead
      const items = applyAnswer(convo.draft.items, body);
      return presentMatches(store, convo, donor, zone, items, convo.draft.source_text, { append: convo.draft.append, source: convo.draft.source });
    }

    case "awaiting_name": {
      const zone = store.get("zones", donor.zone_id);
      const ids = convo.draft?.matched_item_ids || [];
      const toDelivery = () => setState(store, convo, "awaiting_delivery", { draft: { matched_item_ids: ids } });
      const prompt = () => deliveryPrompt(zone, ids.map((id) => store.get("items", id)).filter(Boolean), store);
      // They went straight to "1"/"2"/"3" (pickup/drop-off/neither): fine, don't ask again.
      if (/^\s*[123]\b|pick ?up|drop|neither|none of/i.test(body) && !parseName(body)) {
        store.update("donors", donor.id, { name_skipped: true });
        toDelivery();
        return route(store, getConversation(store, donor.phone), store.get("donors", donor.id), body, cmd, images);
      }
      if (SKIP_NAME.test(body)) {
        store.update("donors", donor.id, { name_skipped: true });
        toDelivery();
        return `No problem!\n\n${prompt()}`;
      }
      const name = images.length ? null : parseName(body);
      if (name) {
        store.update("donors", donor.id, { name });
        toDelivery();
        return `Thanks, ${name}!\n\n${prompt()}`;
      }
      if (images.length || hasItemContent) {
        toDelivery(); // another item instead: keep the matches, ask the name after it
        return intake(store, convo, donor, zone, body, images, { append: true });
      }
      return "Just your first name is great (or reply SKIP).";
    }

    case "awaiting_delivery": {
      const zone = store.get("zones", donor.zone_id);
      const draftItems = (convo.draft?.matched_item_ids || []).map((id) => store.get("items", id)).filter(Boolean);
      if (NONE_WORK.test(body)) return askWhatWorks(store, convo, zone, draftItems);
      if (!/^\s*[12]\b/.test(body) && !images.length) {
        if (OTHER_TIME(zone).test(body)) return scheduleAnswer(store, zone, draftItems, { asked: "other_time" });
        if (UNSURE.test(body)) return scheduleAnswer(store, zone, draftItems, { asked: "unsure" });
      }
      if (/^1\b|pick ?up/i.test(body)) {
        const matched = (convo.draft?.matched_item_ids || []).map((id) => store.get("items", id)).filter(Boolean);
        if (matched.length && matched.every((i) => tooBigForPickup(zone, i))) return deliveryPrompt(zone, matched, store);
        if (!donor.address) {
          setState(store, convo, "awaiting_address");
          return "Great! What's your street address (and apt #)? We only share it with your volunteer driver.";
        }
        return offerPickupDates(store, convo, donor, zone);
      }
      if (/^2\b|drop/i.test(body)) return scheduleDropoff(store, convo, donor);
      if (images.length || hasItemContent) {
        // treat as an additional item; keep the earlier matches
        return intake(store, convo, donor, zone, body, images, { append: true });
      }
      return `Reply 1 for a volunteer pickup (once a week for now, ${pickupSchedule(zone)}) or 2 to drop it off yourself.`;
    }

    case "awaiting_address": {
      if (body.length < 6) return "Could you send your full street address (and apt #)?";
      store.update("donors", donor.id, { address: body });
      return offerPickupDates(store, convo, donor, store.get("zones", donor.zone_id));
    }

    case "awaiting_pickup_date": {
      // "1"/"2" here pick a week; the 1 = pickup / 2 = drop-off prompt is a different state.
      const zone = store.get("zones", donor.zone_id);
      const options = (convo.draft?.run_options || []).map((id) => store.get("runs", id)).filter(Boolean);
      const pick = /^\s*(1\b|first|this)/i.test(body) ? 0 : /^\s*(2\b|second|next|later)/i.test(body) ? 1 : -1;
      if (pick >= 0 && options[pick]) return choosePickupDate(store, convo, donor, zone, options[pick]);
      if (new RegExp(`^\\s*${options.length + 1}\\b`).test(body) || NONE_WORK.test(body) || /\b(no(t)? (good|work)|can'?t|doesn'?t work|other (day|date|week)|another (day|date|week))\b/i.test(body) || OTHER_TIME(zone).test(body)) {
        const items = (convo.draft?.matched_item_ids || []).map((id) => store.get("items", id)).filter(Boolean);
        return askWhatWorks(store, convo, zone, items);
      }
      if (images.length || (hasItemContent && pick < 0 && !/^\d+$/.test(body))) {
        setState(store, convo, "awaiting_delivery", { draft: { matched_item_ids: convo.draft?.matched_item_ids || [] } });
        return intake(store, convo, donor, zone, body, images, { append: true });
      }
      return datePrompt(options, zone);
    }

    case "awaiting_availability": {
      // We asked "what would work better?" after they chose 3 (neither works).
      const zone = store.get("zones", donor.zone_id);
      const ids = convo.draft?.matched_item_ids || [];
      const back = () => setState(store, convo, "awaiting_delivery", { draft: { matched_item_ids: ids } });
      if (/^\s*[12]\b|^\s*(pick ?up|drop ?off)\b/i.test(body)) {
        back();
        return route(store, getConversation(store, donor.phone), donor, body, cmd, images);
      }
      if (images.length) {
        back();
        return intake(store, convo, donor, zone, body, images, { append: true });
      }
      if (!body) return WHAT_WORKS_QUESTION;
      return saveAvailability(store, convo, donor, zone, ids, body);
    }

    case "awaiting_missed_pickup": {
      // The driver didn't find it: 1 = next week's pickup, 2 = drop it off.
      if (/^\s*1\b|next|resched|another|again/i.test(body)) return rescheduleMissed(store, convo, donor);
      if (/^\s*2\b|drop/i.test(body)) return dropoffMissed(store, convo);
      if (images.length || hasItemContent) return intake(store, convo, donor, store.get("zones", donor.zone_id), body, images);
      return MISSED_TEXT;
    }

    case "dropoff_pledged": {
      if (cmd === "DONE" || /dropped|delivered/i.test(body)) return confirmDropoff(store, convo, donor);
      if (hasItemContent) return intake(store, convo, donor, store.get("zones", donor.zone_id), body, images);
      return "Reply DONE once you've dropped it off, or send a photo of something else to give.";
    }

    default:
      setState(store, convo, "awaiting_item");
      return "Send a photo (or a quick description) of what you'd like to give.";
  }
}

async function intake(store, convo, donor, zone, text, images, { append = false } = {}) {
  const result = await classify({ text, images });
  if (result.not_donatable_reason && !result.items.length) {
    return `Hmm, ${result.not_donatable_reason} Try sending a photo of the item you'd like to give.`;
  }
  if (!result.items.length) return "I couldn't tell what that is — could you add a short description (e.g. \"2 kids winter coats, size 6\")?";

  const items = result.items.slice(0, MAX_ITEMS);
  if (result.followup_question && items.some((i) => !i.restricted)) {
    setState(store, convo, "awaiting_followup", {
      draft: {
        items, question: result.followup_question, source_text: text, source: result.source, append,
        matched_item_ids: append ? convo.draft?.matched_item_ids || [] : [],
      },
    });
    const names = items.map((i) => i.name).join(", ");
    return `Thanks! Looks like: ${names}. ${result.followup_question}`;
  }
  return presentMatches(store, convo, donor, zone, items, text, { append, source: result.source });
}

/** Fold a one-line follow-up answer into the draft items (we only ever ask once). */
export function applyAnswer(items, answer) {
  const a = String(answer || "");
  let condition = null;
  if (/\bnew\b|tags|never/i.test(a)) condition = /like/i.test(a) ? "like_new" : "new";
  else if (/like new|barely|excellent|great/i.test(a)) condition = "like_new";
  else if (/good|fine|ok|gently|works/i.test(a)) condition = "good";
  else if (/worn|stain|old|rip|torn|broken|doesn'?t work/i.test(a)) condition = "worn";
  const sizeLike = /\b(size|sz|\d+t\b|xs|s\b|m\b|l\b|xl|\d{1,2}\b)/i.test(a);
  return items.map((i) => ({
    ...i,
    condition: i.condition || condition || "good",
    sizes: i.sizes || (sizeLike ? a.slice(0, 40) : null),
    size: i.size || sizeFromWords(a) || null,
    donor_note: a.slice(0, 200),
  }));
}

/** Size to store: what we know, else a cautious guess (furniture and baby gear count as small furniture). */
function sizeOf(item) {
  return item.size || guessSize(item.category, item.name) || "small_furniture";
}

/** Too big for this zone's volunteer pickups? */
export const tooBigForPickup = (zone, item) => item.size === "large" && !zone.pickup_allows_large;
const TOO_BIG_REASON = "too big for our volunteer cars right now";

function presentMatches(store, convo, donor, zone, items, sourceText, { append = false, source } = {}) {
  const prev = append ? (convo.draft?.matched_item_ids || []) : [];
  const created = [];
  const asked = [];
  const lines = [];
  for (const it of items) {
    const m = matchItem(store, { ...it, donor_note: it.donor_note || sourceText }, zone.id);
    const status = m.type === "need" || m.type === "general" ? "matched" : m.type === "ask" ? "inquiry" : "info_only";
    const row = store.insert("items", {
      donor_id: donor.id,
      zone_id: zone.id,
      name: it.name,
      category: it.category,
      category_label: CATEGORIES[it.category],
      quantity: it.quantity,
      condition: it.condition,
      sizes: it.sizes,
      restricted: it.restricted,
      size: it.restricted ? null : sizeOf(it),
      donor_note: it.donor_note || sourceText || null,
      classified_by: source || convo.draft?.source || null,
      match_type: m.type,
      need_id: m.need?.id || null,
      nonprofit_id: m.nonprofit?.id || null,
      status,
      run_id: null,
    }, "itm");
    if (status === "matched") created.push(row.id);
    if (status === "inquiry") asked.push({ row, m });
    const qty = it.quantity > 1 ? `${it.quantity} × ` : "";
    const icon = { need: "✅ ", general: "👍 ", ask: "🤔 " }[m.type] || "";
    lines.push(`• ${qty}${it.name}: ${icon}${m.message}`);
    if (m.nonprofit && m.type !== "restricted") lines.push(...orgCard(m.nonprofit, { indent: "   " }));
  }
  for (const { row, m } of asked) lines.push(inquiryText(row, m.nonprofit, store));

  const matchedIds = [...prev, ...created];
  if (!matchedIds.length) {
    setState(store, convo, "awaiting_item", { draft: null });
    if (asked.length) return lines.join("\n");
    return `${lines.join("\n")}\n\nThanks for checking before tossing it! Send a photo anytime you have something else to give.`;
  }
  return `${lines.join("\n")}\n\n${nextAfterMatch(store, convo, donor, zone, matchedIds)}`;
}

/**
 * Once a donor has something we can take, ask their first name (once ever, never
 * before), then how it gets there. The name goes on the driver's stop list and in thank-yous.
 */
const needsName = (donor) => !donor.name && !donor.name_skipped;
const NAME_QUESTION = "What's your first name? We'll share it with your driver and the nonprofit so they know who to thank.";
function nextAfterMatch(store, convo, donor, zone, ids) {
  if (needsName(store.get("donors", donor.id))) {
    setState(store, convo, "awaiting_name", { draft: { matched_item_ids: ids } });
    return NAME_QUESTION;
  }
  setState(store, convo, "awaiting_delivery", { draft: { matched_item_ids: ids } });
  return deliveryPrompt(zone, ids.map((id) => store.get("items", id)), store);
}



/**
 * A few lines about where an item is going: mission, how donations are used,
 * and the drop-off address. Shown in texts and on the web pages.
 */
export function orgCard(np, { indent = "", address = true } = {}) {
  return [
    np.about && `${indent}About: ${np.about}`,
    np.use && `${indent}How it's used: ${np.use}`,
    address && np.address && `${indent}📍 ${np.address}${np.dropoff_hours ? ` (${np.dropoff_hours})` : ""}`,
  ].filter(Boolean);
}

const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/** "Saturday mornings (9am–12pm)" */
export function pickupSchedule(zone) {
  const hours = zone.pickup_window.replace(/^\w+ /, "");
  const ends = Number((hours.match(/–(\d+)/) || [])[1]);
  const mornings = /am–/.test(hours) && (ends <= 1 || ends === 12);
  return `${DAY_NAMES[zone.pickup_day]}${mornings ? " mornings" : "s"} (${hours})`;
}

/** When drop-off works: the receiving hours of the places these items are going. */
function dropoffWindow(store, items) {
  const hours = [...new Set(items.map((i) => store?.get("nonprofits", i.nonprofit_id)?.dropoff_hours).filter(Boolean))];
  if (hours.length === 1) return `whenever suits you during their hours (${hours[0]})`;
  return "whenever suits you during each place's hours";
}

const SWITCH_NOTE = "Plans change? Text PICKUP or DROPOFF anytime to switch.";

function deliveryPrompt(zone, items = [], store = null) {
  const big = items.filter((i) => i && tooBigForPickup(zone, i));
  if (big.length && big.length === items.length) {
    return `Your ${big.map((i) => i.name).join(", ")} ${big.length > 1 ? "are" : "is"} ${TOO_BIG_REASON}, so ${big.length > 1 ? "they'll" : "it'll"} need a drop-off. Reply 2 and we'll send the address and hours, or 3 if that doesn't work for you.`;
  }
  const pickupLabel = { stoop: "stoop pickup", doorman: "doorman pickup", business: "pickup" }[zone.pickup_model] || "pickup";
  const note = big.length ? `\n(Your ${big.map((i) => i.name).join(", ")} ${big.length > 1 ? "are" : "is"} ${TOO_BIG_REASON}, so ${big.length > 1 ? "those need" : "that needs"} a drop-off either way.)` : "";
  return `How should it get there?
1 = Volunteer ${pickupLabel}. We pick up once a week for now: ${pickupSchedule(zone)}, this week or next.
2 = Drop it off yourself, ${dropoffWindow(store, items)}.
3 = Neither of these works for me
${SWITCH_NOTE}${note}`;
}

/** 3 = Neither works: ask what would, and put it in front of the coordinator. */
const NONE_WORK = /^\s*3\b|\b(neither|none of (these|those|them)|none work|nothing works)\b/i;
const WHAT_WORKS_QUESTION = "No problem, thanks for telling us. What would work better for you? For example a weekday evening, a Sunday, or someone to carry it down. We'll pass it to our coordinator, who'll text you if we can make it work.";
function askWhatWorks(store, convo, zone, items) {
  setState(store, convo, "awaiting_availability", { draft: { matched_item_ids: items.map((i) => i.id) } });
  return WHAT_WORKS_QUESTION;
}
function saveAvailability(store, convo, donor, zone, ids, text) {
  const at = now().toISOString();
  for (const id of ids) store.update("items", id, { availability_request: text.slice(0, 300), availability_requested_at: at, availability_handled_at: null });
  setState(store, convo, "awaiting_delivery", { draft: { matched_item_ids: ids } });
  return `Thanks, we've passed that along. Our coordinator will text you if we can make it work, and we'll hold your match in the meantime.\nIf plans change, reply 1 for a volunteer pickup (${pickupSchedule(zone)}) or 2 to drop it off yourself.`;
}

/** Donors who chose "neither works" and are waiting on the coordinator. */
export function availabilityRequests(store) {
  const byDonor = new Map();
  for (const i of store.filter("items", (x) => x.status === "matched" && x.availability_request && !x.availability_handled_at)) {
    if (!byDonor.has(i.donor_id)) byDonor.set(i.donor_id, { donor: store.get("donors", i.donor_id), items: [], request: i.availability_request, at: i.availability_requested_at, zone_id: i.zone_id });
    byDonor.get(i.donor_id).items.push(i);
  }
  return [...byDonor.values()].sort((a, b) => a.at.localeCompare(b.at));
}

/** The donor asked about other days or times, or isn't sure which to choose. */
const OTHER_TIME = (zone) => new RegExp(`\\b(${DAY_NAMES.filter((_, i) => i !== zone.pickup_day).map((d) => `${d}s?`).join("|")}|${[0, 6].includes(zone.pickup_day) ? "weekdays?" : "weekends?"}|evenings?|afternoons?|nights?|tonight|another (day|time)|other (day|time)s?|different (day|time)|later in the day|can'?t (do|make)|doesn'?t work|not (around|home|free))\\b`, "i");
const UNSURE = /\b(either|not sure|unsure|don'?t know|dunno|which (is|one)|what'?s easier|whatever|when (is|do|does|are)|what (day|time)|how does)\b/i;
function scheduleAnswer(store, zone, items, { asked }) {
  const when = pickupSchedule(zone);
  const drop = `drop-off works ${dropoffWindow(store, items)}`;
  return asked === "other_time"
    ? `Volunteer pickups only happen once a week for now, on ${when}, so we can't do other days or times yet. If that's tricky, ${drop}: reply 2. Or reply 1 to choose a ${DAY_NAMES[zone.pickup_day]} in the next two weeks, or 3 if neither works and we'll see what we can do.`
    : `Volunteer pickups happen once a week for now, on ${when}: you can choose this week or next. Or ${drop}. Reply 1 for pickup, 2 to drop it off, or 3 if neither works. You can switch later by texting PICKUP or DROPOFF.`;
}

export function publicUrl() {
  return (process.env.PUBLIC_URL || `http://localhost:${process.env.PORT || 3000}`).replace(/\/$/, "");
}

/** The "ask them first" block: contact info + link to a pre-written email draft. */
function inquiryText(item, nonprofit, store) {
  const general = fallbackFor(store, { ...item, condition: item.condition === "worn" ? "good" : item.condition }, item.zone_id);
  const contact = [nonprofit.phone && `📞 ${nonprofit.phone}`, nonprofit.email && `✉️ ${nonprofit.email}`].filter(Boolean).join("\n");
  return [
    "",
    "Ask them first:",
    contact,
    `We wrote the email for you: ${publicUrl()}/ask/${item.id}`,
    "",
    `When they say yes, reply YES and we'll set up pickup or drop-off.${general ? ` Or reply OTHER to send it to ${general.name} instead.` : " If they can't use it, reply OTHER."}`,
  ].filter((l) => l !== null && l !== undefined).join("\n");
}

/** Donor (or coordinator) heard back "yes": the inquiry items become real matches. */
export function confirmInquiries(store, convo, donor, items) {
  for (const it of items) store.update("items", it.id, { status: "matched", match_type: "need", confirmed_by_nonprofit: true });
  const ids = items.map((i) => i.id);
  const prior = ["awaiting_delivery", "awaiting_name"].includes(convo.state) ? convo.draft?.matched_item_ids || [] : [];
  const np = store.get("nonprofits", items[0].nonprofit_id);
  const names = items.map((i) => i.name).join(", ");
  return `Great news — ${np?.name || "they"} will take your ${names}! 🎉\n\n${nextAfterMatch(store, convo, donor, store.get("zones", donor.zone_id), [...prior, ...ids])}`;
}

/** Nonprofit said no (or donor doesn't want to wait): send to the general reuse partner. */
export function rerouteInquiries(store, convo, donor, items) {
  const general = fallbackFor(store, items[0], items[0].zone_id);
  if (!general) {
    for (const it of items) store.update("items", it.id, { status: "info_only", match_type: "recycle" });
    setState(store, convo, "awaiting_item", { draft: null });
    return `Thanks for checking! ${NO_FALLBACK_TEXT}\n\nSend a photo anytime you have something else to give.`;
  }
  for (const it of items) store.update("items", it.id, { status: "matched", match_type: "general", need_id: null, nonprofit_id: general.id });
  const ids = items.map((i) => i.id);
  const prior = ["awaiting_delivery", "awaiting_name"].includes(convo.state) ? convo.draft?.matched_item_ids || [] : [];
  return `No problem — ${general.name} can put your ${items.map((i) => i.name).join(", ")} to use. 👍\n${orgCard(general).join("\n")}\n\n${nextAfterMatch(store, convo, donor, store.get("zones", donor.zone_id), [...prior, ...ids])}`;
}

/** Admin-side helpers: same transitions, driven from the coordinator dashboard. */
export function adminResolveInquiry(store, itemId, accepted) {
  const item = store.get("items", itemId);
  if (!item || item.status !== "inquiry") return null;
  const donor = store.get("donors", item.donor_id);
  const convo = getConversation(store, donor.phone);
  const text = accepted ? confirmInquiries(store, convo, donor, [item]) : rerouteInquiries(store, convo, donor, [item]);
  return { phone: donor.phone, text };
}

export { inquiryEmail, parseName };

/** Offer the next two pickup runs that still have room (or book the only one). */
function offerPickupDates(store, convo, donor, zone) {
  const ids = convo.draft?.matched_item_ids || [];
  const units = pickupUnits(store, zone, ids);
  const runs = eligibleRuns(store, zone, { units, donorId: donor.id });
  if (!runs.length) {
    setState(store, convo, "awaiting_delivery", { draft: { matched_item_ids: ids } });
    return "Sorry, our next few pickups are full. Reply 2 to drop it off yourself and we'll send the address and hours.";
  }
  if (runs.length === 1) return bookPickup(store, convo, donor, zone, runs[0], ids);
  setState(store, convo, "awaiting_pickup_date", { draft: { matched_item_ids: ids, run_options: runs.map((r) => r.id) } });
  return datePrompt(runs, zone);
}

function datePrompt(runs, zone) {
  return `Which pickup works?\n${runs.map((r, i) => `${i + 1} = ${fmtDate(r.date)}`).join("\n")}\n${runs.length + 1} = Neither works\n(${zone.pickup_window.replace(/^\w+ /, "")})`;
}

/** Donor picked a week. Re-check it's still open (the cutoff may have passed, or it filled up). */
function choosePickupDate(store, convo, donor, zone, run) {
  const ids = convo.draft?.matched_item_ids || [];
  const units = pickupUnits(store, zone, ids);
  const still = eligibleRuns(store, zone, { units, donorId: donor.id, limit: 10 }).some((r) => r.id === run.id);
  if (!still) {
    const again = offerPickupDates(store, convo, donor, zone);
    return `Sorry, the ${fmtDate(run.date)} pickup just closed. ${again}`;
  }
  return bookPickup(store, convo, donor, zone, run, ids);
}

const pickupUnits = (store, zone, ids) =>
  ids.map((id) => store.get("items", id)).filter((i) => !tooBigForPickup(zone, i)).reduce((s, i) => s + unitsFor(i), 0);

function bookPickup(store, convo, donor, zone, run, ids) {
  const items = ids.map((id) => store.get("items", id));
  const big = items.filter((i) => tooBigForPickup(zone, i));
  // SoHo business stops are always hand-offs; elsewhere a donor can ask for one.
  const handoff = zone.pickup_model === "business";
  for (const item of items.filter((i) => !big.includes(i))) {
    store.update("items", item.id, { status: "pickup_scheduled", run_id: run.id, ...(handoff ? { handoff: true } : {}) });
    pledge(store, item);
  }
  setState(store, convo, "done", { draft: null });
  let text = `You're on the ${fmtDate(run.date)} pickup (${run.window.replace(/^\w+ /, "")}). 🙌\n${zone.pickup_instructions}\nWe'll text a reminder the night before and let you know where it ends up.`;
  text += handoff
    ? "\nYour driver will text when they're about 10 minutes away so you can hand it over."
    : "\nNeed to hand it over in person? Reply HANDOFF and your driver will text when they're close.";
  text += "\nCan't make it? Reply SKIP to move to next week, or DROPOFF to bring it yourself.";
  if (big.length) {
    text += `\n\nYour ${big.map((i) => i.name).join(", ")} ${big.length > 1 ? "are" : "is"} ${TOO_BIG_REASON}. ${dropoffDetails(store, big.map((i) => i.id))}`;
    setState(store, convo, "dropoff_pledged", { draft: null });
  }
  return text;
}

const scheduledPickups = (store, donor) => store.filter("items", (i) => i.donor_id === donor.id && i.status === "pickup_scheduled");

/** SKIP: move the donor's next pickup to the next run that's open and has room. */
function skipPickup(store, convo, donor) {
  const items = scheduledPickups(store, donor);
  if (!items.length) return "You don't have a pickup scheduled right now. Send a photo anytime you have something to give.";
  const current = store.get("runs", items.map((i) => i.run_id).sort((a, b) => store.get("runs", a).date.localeCompare(store.get("runs", b).date))[0]);
  const moving = items.filter((i) => i.run_id === current.id);
  const zone = store.get("zones", current.zone_id);
  const [next] = eligibleRuns(store, zone, { units: moving.reduce((s, i) => s + unitsFor(i), 0), donorId: donor.id, after: current.date, limit: 1 });
  if (!next) return `Sorry, the pickups after ${fmtDate(current.date)} are full. You can keep ${fmtDate(current.date)}, or reply NEW to start over and choose drop-off.`;
  for (const i of moving) store.update("items", i.id, { run_id: next.id, skipped_from: current.id });
  return `No problem! You're moved to the ${fmtDate(next.date)} pickup (${next.window.replace(/^\w+ /, "")}). We'll remind you the night before.`;
}

/** HANDOFF: the donor wants to hand items over in person, so the driver texts on the way. */
function requestHandoff(store, donor) {
  const items = scheduledPickups(store, donor);
  if (!items.length) return "You don't have a pickup scheduled right now. Send a photo anytime you have something to give.";
  for (const i of items) store.update("items", i.id, { handoff: true });
  return "Got it! Your driver will text when they're about 10 minutes away so you can hand it over in person.";
}

export const MISSED_TEXT = "Your driver came by and didn't see it. Reply 1 to move to next week's pickup, or 2 to drop it off yourself.";

/**
 * Driver tapped "Not found" at a stop. The items keep their pledge while the
 * donor decides; returns the text to send them.
 */
export function markNotFound(store, runId, donorId) {
  const items = store.filter("items", (i) => i.run_id === runId && i.donor_id === donorId && i.status === "pickup_scheduled");
  if (!items.length) return null;
  for (const i of items) store.update("items", i.id, { status: "not_found", not_found_at: now().toISOString() });
  const donor = store.get("donors", donorId);
  setState(store, getConversation(store, donor.phone), "awaiting_missed_pickup", { draft: { missed_item_ids: items.map((i) => i.id), missed_run_id: runId } });
  return { phone: donor.phone, text: MISSED_TEXT };
}

function rescheduleMissed(store, convo, donor) {
  const items = (convo.draft?.missed_item_ids || []).map((id) => store.get("items", id)).filter((i) => i?.status === "not_found");
  const missedRun = store.get("runs", convo.draft?.missed_run_id);
  const zone = store.get("zones", donor.zone_id);
  const [next] = eligibleRuns(store, zone, { units: items.reduce((s, i) => s + unitsFor(i), 0), donorId: donor.id, after: missedRun?.date, limit: 1 });
  if (!next) return "Sorry, the next pickups are full. Reply 2 and we'll send the drop-off address and hours instead.";
  for (const i of items) store.update("items", i.id, { status: "pickup_scheduled", run_id: next.id });
  setState(store, convo, "done", { draft: null });
  return `You're on the ${fmtDate(next.date)} pickup (${next.window.replace(/^\w+ /, "")}). ${zone.pickup_instructions} We'll remind you the night before.`;
}

function dropoffMissed(store, convo) {
  const ids = (convo.draft?.missed_item_ids || []).filter((id) => store.get("items", id)?.status === "not_found");
  setState(store, convo, "dropoff_pledged", { draft: null });
  return dropoffDetails(store, ids, { alreadyPledged: true });
}

export const CANT_TAKE_REASONS = { wet: "it was wet", stained: "it was stained", broken: "it was broken", not_as_described: "it wasn't what we expected from the description" };

/** Driver tapped "Can't take": release the pledge and tell the donor kindly (the item stays with them). */
export function markCantTake(store, runId, donorId, reason) {
  const items = store.filter("items", (i) => i.run_id === runId && i.donor_id === donorId && i.status === "pickup_scheduled");
  if (!items.length) return null;
  const why = CANT_TAKE_REASONS[reason] || "it couldn't go on this run";
  for (const i of items) markDeclined(store, i.id, why);
  const donor = store.get("donors", donorId);
  const names = items.map((i) => i.name).join(", ");
  return { phone: donor.phone, text: `Your driver couldn't take your ${names} today (${why}). Thank you so much for thinking of your neighbors, and send a photo anytime you have something else to give. 💛` };
}

/** The night-before reminder for each donor on a run. */
export function pickupReminders(store, runId) {
  const run = store.get("runs", runId);
  const zone = store.get("zones", run.zone_id);
  const donorIds = [...new Set(store.filter("items", (i) => i.run_id === run.id && i.status === "pickup_scheduled").map((i) => i.donor_id))];
  return donorIds.map((id) => store.get("donors", id)).filter((d) => !d.opted_out).map((d) => ({
    phone: d.phone,
    text: `Reminder: your ${zone.name} pickup is tomorrow, ${run.window}. ${zone.pickup_instructions} Reply SKIP if it won't be ready and we'll move you to next week.`,
  }));
}

function scheduleDropoff(store, convo, donor) {
  const ids = convo.draft?.matched_item_ids || [];
  setState(store, convo, "dropoff_pledged", { draft: null });
  return dropoffDetails(store, ids);
}

/**
 * PICKUP / DROPOFF: change how items get there.
 * Before booking (address or date question) this picks the other route for the matched items;
 * after booking it moves scheduled pickups to drop-off, or pledged drop-offs onto a pickup.
 */
function switchDelivery(store, convo, donor, method) {
  const zone = store.get("zones", donor.zone_id);
  const mine = (status) => store.filter("items", (i) => i.donor_id === donor.id && i.status === status);

  if (convo.state === "awaiting_missed_pickup") return method === "pickup" ? rescheduleMissed(store, convo, donor) : dropoffMissed(store, convo);
  if (["awaiting_address", "awaiting_pickup_date"].includes(convo.state)) {
    if (method === "dropoff") return scheduleDropoff(store, convo, donor);
    return convo.state === "awaiting_address"
      ? "Great, pickup it is! What's your street address (and apt #)?"
      : datePrompt((convo.draft?.run_options || []).map((id) => store.get("runs", id)).filter(Boolean), zone);
  }

  if (method === "dropoff") {
    const scheduled = mine("pickup_scheduled");
    if (!scheduled.length) {
      return mine("dropoff_pledged").length
        ? "You're already set to drop it off. Reply DONE once you have, or text PICKUP for a volunteer pickup instead."
        : "You don't have anything waiting to go right now. Send a photo anytime you have something to give.";
    }
    const dates = [...new Set(scheduled.map((i) => fmtDate(store.get("runs", i.run_id)?.date)))].join(" and ");
    setState(store, convo, "dropoff_pledged", { draft: null });
    return `No problem, you're off the ${dates} pickup. ${dropoffDetails(store, scheduled.map((i) => i.id), { alreadyPledged: true })}`;
  }

  const pledged = mine("dropoff_pledged");
  if (!pledged.length) {
    const scheduled = mine("pickup_scheduled");
    if (scheduled.length) return `You're already on the ${fmtDate(store.get("runs", scheduled[0].run_id)?.date)} pickup. Reply SKIP to move it a week, or DROPOFF to drop it off yourself.`;
    return "You don't have anything waiting to go right now. Send a photo anytime you have something to give.";
  }
  const movable = pledged.filter((i) => !tooBigForPickup(zone, i));
  if (!movable.length) return deliveryPrompt(zone, pledged, store);
  // Back to "matched" (the pickup booking pledges them again), then the usual pickup questions.
  for (const i of movable) {
    if (i.need_id) {
      const need = store.get("needs", i.need_id);
      store.update("needs", need.id, { qty_pledged: Math.max(0, need.qty_pledged - (i.quantity || 1)) });
    }
    store.update("items", i.id, { status: "matched", pledged_at: null, dropoff_reminder_at: null });
  }
  setState(store, convo, "awaiting_delivery", { draft: { matched_item_ids: movable.map((i) => i.id) } });
  const reply = route(store, getConversation(store, donor.phone), store.get("donors", donor.id), "1", "1", []);
  const kept = pledged.filter((i) => !movable.includes(i));
  return kept.length ? `${reply}\n\n(Your ${kept.map((i) => i.name).join(", ")} ${kept.length > 1 ? "are" : "is"} ${TOO_BIG_REASON}, so that's still a drop-off.)` : reply;
}

/** Pledge items as drop-offs and say where to bring them. */
function dropoffDetails(store, ids, { alreadyPledged = false } = {}) {
  const byNp = {};
  for (const id of ids) {
    const item = store.get("items", id);
    store.update("items", id, { status: "dropoff_pledged", run_id: null, pledged_at: now().toISOString(), dropoff_reminder_at: null });
    if (!alreadyPledged) pledge(store, item);
    (byNp[item.nonprofit_id] ||= []).push(item.name);
  }
  const where = Object.entries(byNp).map(([npId, names]) => {
    const np = store.get("nonprofits", npId);
    return [`📍 ${np.name}`, np.address, `Hours: ${np.dropoff_hours}`, np.phone && `📞 ${np.phone}`, np.how, `(${names.join(", ")})`].filter(Boolean).join("\n");
  });
  return `Here's where to bring it:\n${where.join("\n\n")}\n\nReply DONE once you've dropped it off. Rather have a volunteer pick it up? Text PICKUP. Thank you!`;
}

function confirmDropoff(store, convo, donor) {
  const pending = store.filter("items", (i) => i.donor_id === donor.id && i.status === "dropoff_pledged");
  if (!pending.length) return "Got it! Send a photo anytime you have something else to give.";
  for (const item of pending) markDelivered(store, item.id, { notify: false });
  setState(store, convo, "done");
  return `Amazing — thank you! 💛 You've now given ${store.get("donors", donor.id).donations} item(s) through ${BRAND}. Got anything else? Just send a photo.`;
}

function pledge(store, item) {
  if (!item.need_id) return;
  const need = store.get("needs", item.need_id);
  store.update("needs", need.id, { qty_pledged: need.qty_pledged + (item.quantity || 1) });
}

/**
 * Close the loop: item reached the nonprofit. Moves pledged → received and
 * (optionally) returns the thank-you text to send the donor.
 */
export function markDelivered(store, itemId, { notify = true } = {}) {
  const item = store.get("items", itemId);
  if (!item || item.status === "delivered") return null;
  if (item.need_id) {
    const need = store.get("needs", item.need_id);
    const qty = item.quantity || 1;
    store.update("needs", need.id, {
      qty_pledged: Math.max(0, need.qty_pledged - qty),
      qty_received: need.qty_received + qty,
    });
  }
  store.update("items", itemId, { status: "delivered", delivered_at: new Date().toISOString() });
  const donor = store.get("donors", item.donor_id);
  store.update("donors", donor.id, { donations: (donor.donations || 0) + (item.quantity || 1) });
  if (!notify) return null;
  const np = store.get("nonprofits", item.nonprofit_id);
  const need = item.need_id ? store.get("needs", item.need_id) : null;
  const progress = need?.drive ? ` The ${need.drive} is now at ${need.qty_received}/${need.qty_needed}!` : "";
  return { phone: donor.phone, text: `Your ${item.name} just arrived at ${np?.name || "our partner"}. 💛 Thank you, ${donor.name || "neighbor"}!${progress}` };
}

/** Nonprofit can't use it: release the pledge and tell the donor gently. */
export function markDeclined(store, itemId, reason = "") {
  const item = store.get("items", itemId);
  if (!item) return null;
  if (item.need_id && ["pickup_scheduled", "dropoff_pledged", "picked_up", "not_found", "at_hub", "out_for_delivery"].includes(item.status)) {
    const need = store.get("needs", item.need_id);
    store.update("needs", need.id, { qty_pledged: Math.max(0, need.qty_pledged - (item.quantity || 1)) });
  }
  store.update("items", itemId, { status: "declined", decline_reason: reason });
  const donor = store.get("donors", item.donor_id);
  return { phone: donor.phone, text: `Update on your ${item.name}: our partner couldn't use it this time${reason ? ` (${reason})` : ""}. We'll route it to a reuse partner instead. Thanks for giving!` };
}
