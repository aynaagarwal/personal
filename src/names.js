// First names from a text reply ("it's Ana" → "Ana"). Shared by flow.js and converse.js.
import { mentionsItem } from "./classify.js";

const NAME_PREFIX = /^(hi[,!]?\s+)?(it'?s|i'?m|i am|my name is|my name'?s|this is|call me|name'?s|name is)\s+/i;
const NOT_NAMES = /^(yes|no|ok|okay|sure|hi|hello|hey|thanks?|pickup|pick|drop|dropoff|new|done|help|stop|skip|other)$/i;
/** "it's Ana", "Ana", "ana b." → "Ana"; anything else → null. */
export function parseName(text) {
  const raw = String(text || "").trim();
  const introduced = NAME_PREFIX.test(raw);
  const t = raw.replace(NAME_PREFIX, "").replace(/[.!🙂😊]+$/u, "").trim();
  const words = t.split(/\s+/);
  if (!t || words.length > 3) return null;
  if (!introduced && (words.length > 2 || mentionsItem(t))) return null;
  if (!words.every((w) => /^[\p{L}][\p{L}'’.-]{0,29}$/u.test(w))) return null;
  if (NOT_NAMES.test(words[0])) return null;
  const first = words[0].replace(/\.$/, "");
  // Keep the donor's own capitals (McKenzie, DeShawn); fix all-lower or ALL-CAPS.
  if (first !== first.toLowerCase() && first !== first.toUpperCase()) return first;
  return first.toLowerCase().replace(/(^|[-'’])(\p{L})/gu, (m, sep, c) => sep + c.toUpperCase());
}

export const SKIP_NAME = /^(no|nope|skip|pass|rather not|prefer not|i'?d rather not|no thanks|n\/a|none|why)\b/i;
