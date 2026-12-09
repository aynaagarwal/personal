// Turns a donor's photo and/or text into structured items.
// Uses Claude (vision + structured outputs) when ANTHROPIC_API_KEY or an
// `ant auth login` profile is available; otherwise falls back to a keyword
// classifier so the whole flow can be demoed offline.
import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { CATEGORIES, CATEGORY_KEYS, CONDITIONS, RESTRICTED } from "./categories.js";
import { SIZES } from "./runs.js";

const MODEL = process.env.CLAUDE_MODEL || "claude-opus-5-5";

const ItemSchema = z.object({
  name: z.string().describe("Short plain-English name, e.g. 'kids winter coat' or 'set of 4 dinner plates'"),
  category: z.enum(CATEGORY_KEYS),
  quantity: z.number().int().min(1),
  condition: z.enum(CONDITIONS).nullable().describe("null if you can't tell from the photo/text"),
  sizes: z.string().nullable().describe("Clothing/shoe sizes or rough dimensions if relevant, else null"),
  restricted: z.enum(Object.keys(RESTRICTED)).nullable().describe("Set when the item is one partners can't accept"),
  size: z
    .enum(SIZES)
    .nullable()
    .describe("Space it takes in a volunteer's car: bag (fits in a shopping bag), box (a moving box), small_furniture (fits in a hatchback: chair, nightstand, stroller), large (needs a van: dresser, sofa, bed frame). null if you can't tell and it matters."),
});

const ClassificationSchema = z.object({
  items: z.array(ItemSchema),
  followup_question: z
    .string()
    .nullable()
    .describe("ONE short SMS question if something important is missing (condition, clothing size, safety). null if nothing is needed."),
  not_donatable_reason: z.string().nullable().describe("If the photo isn't of a donatable item at all, explain briefly. Else null."),
});

const SYSTEM = `You help neighbors in New York City donate household items to local nonprofits.
A donor sent a photo and/or a text message describing what they want to give. Identify each distinct item.

Categories:
${Object.entries(CATEGORIES).map(([k, v]) => `- ${k}: ${v}`).join("\n")}

Restricted items partners cannot accept (set "restricted"):
${Object.keys(RESTRICTED).map((k) => `- ${k}`).join("\n")}

Guidance:
- Group obvious bundles ("a bag of kids clothes") into one item with an estimated quantity.
- Winter coats, jackets, snow pants, hats and gloves are coats_winter regardless of age.
- Suits, blazers, dress shirts, and work-appropriate dresses are professional_attire.
- Furniture that fits in a hatchback (chair, nightstand, lamp) is furniture_small; dressers, sofas, bed frames are furniture_large.
- Judge condition conservatively from the photo. If you can't tell, use null.
- Ask a follow-up only when it changes where the item can go: condition when unknown, kids' clothing size, whether electronics work. Keep it under 120 characters, friendly, SMS style.
- If the donor's text already answers something, don't ask again.
- Estimate size for every item. Clothes, linens, toys and books are usually bag or box. When the size of furniture or baby gear isn't clear, set size to null and fold a size question into your one follow-up (e.g. "What condition is it in, and would it fit in a hatchback?"). Never ask two separate questions.`;

let client = null;
function getClient() {
  if (client) return client;
  client = new Anthropic();
  return client;
}

export function aiEnabled() {
  if (process.env.OFFLINE_CLASSIFIER === "1") return false;
  return Boolean(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN || process.env.ANTHROPIC_PROFILE || process.env.USE_ANT_PROFILE === "1" || antSignedIn());
}

// True when `ant auth login` has saved a profile on this machine. Only checks
// that the config file exists; never reads the stored credentials.
function antSignedIn() {
  const base = process.env.ANTHROPIC_CONFIG_DIR
    || (process.platform === "win32" && process.env.APPDATA ? path.join(process.env.APPDATA, "Anthropic") : path.join(os.homedir(), ".config", "anthropic"));
  return fs.existsSync(path.join(base, "configs", "default.json"));
}

/**
 * @param {{ text?: string, images?: {mediaType: string, data: string}[], context?: string }} input
 *   images are base64 (no data: prefix). context = earlier answers in the conversation.
 */
export async function classify({ text = "", images = [], context = "" }) {
  if (!aiEnabled()) return { ...keywordClassify(`${context} ${text}`), source: "keywords" };
  try {
    return { ...(await claudeClassify({ text, images, context })), source: "claude" };
  } catch (err) {
    console.error("[classify] Claude call failed, using keyword fallback:", err?.status ?? "", err?.message);
    return { ...keywordClassify(`${context} ${text}`), source: "keywords" };
  }
}

async function claudeClassify({ text, images, context }) {
  const content = [];
  for (const img of images.slice(0, 4)) {
    content.push({ type: "image", source: { type: "base64", media_type: img.mediaType, data: img.data } });
  }
  const parts = [];
  if (context) parts.push(`Earlier in this conversation the donor said: ${context}`);
  parts.push(text ? `Donor's message: ${text}` : "The donor sent only a photo.");
  content.push({ type: "text", text: parts.join("\n") });

  const response = await getClient().beta.messages.parse({
    model: MODEL,
    max_tokens: 4000,
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default", // if a safety classifier declines, the API re-runs on a fallback model
    output_config: { effort: "low", format: betaZodOutputFormat(ClassificationSchema) },
    system: SYSTEM,
    messages: [{ role: "user", content }],
  });

  if (response.stop_reason === "refusal" || !response.parsed_output) {
    throw new Error(`no parsed output (stop_reason=${response.stop_reason})`);
  }
  return response.parsed_output;
}

// --- Offline fallback ------------------------------------------------------

const KEYWORDS = [
  ["car_seat", /car ?seat/i, "restricted"],
  ["crib", /\bcrib\b/i, "restricted"],
  ["mattress", /mattress/i, "restricted"],
  ["large_appliance", /\b(fridge|refrigerator|washer|dryer|dishwasher|oven|stove)\b/i, "restricted"],
  ["hazardous", /\b(paint|batter(y|ies)|chemical|propane)\b/i, "restricted"],
  ["coats_winter", /\b(coats?|parkas?|jackets?|snow ?pants|scarf|scarves|gloves|mittens|winter hats?|puffers?|snowsuits?)\b/i],
  ["professional_attire", /\b(suits?|blazers?|dress shirts?|slacks|ties|business attire)\b/i],
  ["baby_gear", /\b(strollers?|carriers?|high ?chairs?|bouncers?|baby gear|pack ?n ?play)\b/i],
  ["clothing_kids", /\b(kids?|child(ren)?|toddler|boys?|girls?|baby)\b.*\b(cloth|shirt|pants|dress|onesie|outfit)/i],
  ["shoes", /\b(shoes?|boots|sneakers|heels)\b/i],
  ["toys_games", /\b(toys?|lego|games?|puzzles?|doll|stuffed)\b/i],
  ["books", /\b(books?|novels?|paperbacks?|hardcovers?|cookbooks?)\b/i],
  ["school_supplies", /\b(backpack|school supplies|notebooks|crayons)\b/i],
  ["housewares", /\b(pots?|pans?|dish(es)?|plates?|mugs?|kitchen|utensils|silverware|glasses)\b/i],
  ["linens_bedding", /\b(sheets?|towels?|blankets?|comforter|duvet|pillows?|bedding|linens)\b/i],
  ["furniture_large", /\b(dressers?|sofas?|couch(es)?|bed ?frames?|wardrobes?|bookcases?|dining tables?)\b/i],
  ["furniture_small", /\b(chairs?|nightstands?|lamps?|side tables?|stools?|shel(f|ves))\b/i],
  ["electronics", /\b(laptops?|tvs?|monitors?|microwaves?|toasters?|blenders?|phones?|tablets?|speakers?)\b/i],
  ["hygiene_unopened", /\b(unopened|sealed)\b.*\b(toiletr|shampoo|soap|toothpaste|deodorant)/i],
  ["pet_supplies", /\b(leash(es)?|harness(es)?|crates?|pet (bed|carrier|toy)s?|dog (bed|toy|bowl)s?|cat (tree|toy|bed)s?|litter box)\b/i],
  ["sports_outdoor", /\b(bike|bicycle|helmet|ball|tent|skates?|yoga)\b/i],
  ["clothing_adult", /\b(cloth(es|ing)|shirts?|pants|jeans|sweaters?|dress(es)?)\b/i],
];

/** Does this text name a kind of item we know? (Used to tell "kids coats" from a first name.) */
export const mentionsItem = (text) => KEYWORDS.some(([, re]) => re.test(String(text || "")));

export function keywordClassify(text) {
  const t = String(text || "");
  const items = [];
  for (const [key, re, kind] of KEYWORDS) {
    const hit = re.exec(t);
    if (!hit) continue;
    if (kind === "restricted") {
      items.push({ name: key.replace(/_/g, " "), category: "other", quantity: 1, condition: null, sizes: null, restricted: key, size: null });
    } else if (!items.some((i) => i.category === key)) {
      const qty = Number((t.match(/\b(\d{1,3})\b(?!\d)/) || [])[1]) || 1;
      items.push({ name: hit[0].toLowerCase(), category: key, quantity: qty > 500 ? 1 : qty, condition: guessCondition(t), sizes: null, restricted: null, size: guessSize(key, t) });
    }
    if (items.length >= 3) break;
  }
  if (!items.length && t.trim()) {
    items.push({ name: t.trim().slice(0, 40), category: "other", quantity: 1, condition: guessCondition(t), sizes: null, restricted: null, size: guessSize("other", t) });
  }
  const needsCondition = items.some((i) => !i.restricted && !i.condition);
  const needsSize = items.some((i) => !i.restricted && !i.size);
  // One question at most: size is folded into the condition question when both are unknown.
  const followup_question = needsCondition && needsSize
    ? "What condition is it in (NEW, GOOD or WORN), and would it fit in a bag or box, or is it furniture-sized?"
    : needsCondition
      ? "What condition is it in? Reply NEW, GOOD, or WORN."
      : needsSize ? "Would it fit in a bag or box, or is it furniture-sized?" : null;
  return { items, followup_question, not_donatable_reason: null };
}

/** Size from the words used, else from the category; null when it matters and isn't clear. */
export function guessSize(category, text = "") {
  const fromWords = sizeFromWords(text);
  if (fromWords) return fromWords;
  if (category === "furniture_large") return "large";
  if (category === "furniture_small") return "small_furniture";
  if (category === "baby_gear") return null; // a carrier fits in a bag; a stroller doesn't — ask
  if (["books", "housewares", "electronics", "toys_games", "school_supplies", "hygiene_unopened"].includes(category)) return "box";
  return "bag";
}

/** Size words in a donor's text or follow-up answer. */
export function sizeFromWords(text) {
  const t = String(text || "");
  if (/\b(huge|needs a van|won'?t fit|sofa|couch|dresser|bed ?frame|wardrobe)\b/i.test(t)) return "large";
  if (/\b(furniture|big|bulky|hatchback|car|stroller|high ?chair)\b/i.test(t)) return "small_furniture";
  if (/\bbox(es)?\b/i.test(t)) return "box";
  if (/\bbags?\b/i.test(t)) return "bag";
  return null;
}

function guessCondition(t) {
  if (/\b(brand new|new with tags|nwt|never used|unused|new)\b/i.test(t)) return "new";
  if (/\blike new\b|barely used|excellent/i.test(t)) return "like_new";
  if (/\b(good|gently used|great)\b/i.test(t)) return "good";
  if (/\b(worn|stained|torn|old|ripped|broken)\b/i.test(t)) return "worn";
  return null;
}
