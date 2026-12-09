// Need-led matching: an item goes to an open nonprofit need first, a general
// reuse partner second, and a "here's how to recycle it" answer last.
import { CONDITIONS, RESTRICTED } from "./categories.js";
import { NO_FALLBACK_TEXT } from "./dropoff_sites.js";

const CONDITION_RANK = Object.fromEntries(CONDITIONS.map((c, i) => [c, CONDITIONS.length - i])); // new=4 ... worn=1

export function meetsCondition(condition, min) {
  if (!min) return true;
  if (!condition) return true; // unknown: let the nonprofit decide at review
  return CONDITION_RANK[condition] >= CONDITION_RANK[min];
}

export function remaining(need) {
  return Math.max(0, need.qty_needed - need.qty_received - need.qty_pledged);
}

// --- Exact vs. close fit -------------------------------------------------
// A need lists the item words it covers (`accepts`, or the words in its title).
// An item is an EXACT fit when its name contains one of them; otherwise a
// same-category need is only a CLOSE fit, and we ask the nonprofit first.

const STOP = new Set(["and", "or", "the", "a", "an", "of", "for", "with", "all", "sizes", "size", "kids", "kid", "adult", "new", "like", "clean", "good", "set", "pair", "pairs", "bag", "box", "lot", "some", "old", "used", "work", "items", "stuff", "things"]);

export function stem(word) {
  const w = word.toLowerCase().replace(/[^a-z]/g, "");
  if (w.length > 4 && w.endsWith("ies")) return w.slice(0, -3) + "y";
  if (w.length > 4 && /(ches|shes|xes|sses)$/.test(w)) return w.slice(0, -2);
  if (w.length > 3 && w.endsWith("s") && !w.endsWith("ss")) return w.slice(0, -1);
  return w;
}

function words(text) {
  return String(text || "").split(/[^a-zA-Z]+/).map(stem).filter((w) => w.length > 2 && !STOP.has(w));
}

/** Item words a need covers: its explicit `accepts` list, else its title. */
export function needWords(need) {
  const src = Array.isArray(need.accepts) && need.accepts.length ? need.accepts.join(" ") : need.title;
  return new Set(words(src));
}

/** Does this item's name match something the need explicitly lists? */
export function isExactFit(item, need) {
  const covered = needWords(need);
  return words(item.name).some((w) => covered.has(w));
}

/** Short "they're collecting X" phrase for messages. */
export function needSummary(need) {
  return (Array.isArray(need.accepts) && need.accepts.length ? need.accepts.slice(0, 4).join(", ") : need.title).replace(/\s*\([^)]*\)/g, "").toLowerCase();
}

/**
 * @returns {{type: 'need'|'ask'|'general'|'recycle'|'restricted', need?, nonprofit?, message: string}}
 *   'ask' = right category but not on the nonprofit's list: check with them first.
 */
export function matchItem(store, item, zoneId, today = new Date().toISOString().slice(0, 10)) {
  if (item.restricted) {
    return { type: "restricted", message: RESTRICTED[item.restricted] || "Our partners can't accept this item." };
  }

  const candidates = store
    .filter("needs", (n) => n.active && n.category === item.category && remaining(n) > 0 && (!n.deadline || n.deadline >= today))
    .filter((n) => meetsCondition(item.condition, n.min_condition))
    .map((n) => {
      const np = store.get("nonprofits", n.nonprofit_id);
      let score = 0;
      const exact = isExactFit(item, n);
      if (exact) score += 100; // an item on the list beats any close match
      if (np?.zone_id === zoneId) score += 10; // same neighborhood first
      if (n.drive) score += 3; // active drives get priority
      const daysLeft = n.deadline ? (Date.parse(n.deadline) - Date.parse(today)) / 864e5 : 90;
      score += Math.max(0, 3 - daysLeft / 10); // urgent needs float up
      score += Math.min(2, remaining(n) / n.qty_needed * 2); // least-filled needs float up
      return { need: n, nonprofit: np, score, exact };
    })
    .sort((a, b) => b.score - a.score);

  if (candidates.length) {
    const { need, nonprofit, exact } = candidates[0];
    // Pickups and drives are organized by neighborhood, so a need in another
    // neighborhood loses to a local drop-off site that definitely takes the item.
    const local = nonprofit?.zone_id !== zoneId ? fallbackFor(store, item, zoneId) : null;
    const useLocal = local && local.zone_id === zoneId && !local.accepts_worn;
    if (exact && !useLocal) return { type: "need", need, nonprofit, message: `${nonprofit.name} needs this: "${need.title}"` };
    if (useLocal) {
      return { type: "general", nonprofit: local, message: `No neighborhood drive needs this right now, but ${local.name} takes it.` };
    }
    return {
      type: "ask",
      need,
      nonprofit,
      message: `Not on anyone's list yet, but ${nonprofit.name} is collecting ${needSummary(need)} and might take it.`,
    };
  }

  const site = fallbackFor(store, item, zoneId);
  if (site && !site.accepts_worn) {
    return { type: "general", nonprofit: site, message: `No neighborhood drive needs this right now, but ${site.name} takes it.` };
  }
  if (site?.accepts_worn) {
    return {
      type: "recycle",
      nonprofit: site,
      message: `This one's a bit too worn for our partners, but textiles shouldn't go in the trash. ${site.name} takes them in any condition: ${site.dropoff_hours}.`,
    };
  }
  return {
    type: "recycle",
    message: NO_FALLBACK_TEXT,
  };
}

/**
 * The neighborhood fallback for an item no nonprofit asked for: a site in the
 * donor's zone that takes this category (lowest priority number first), then a
 * citywide one. Textile recyclers (accepts_worn) are used only for worn items,
 * so anything still usable goes to reuse first.
 */
export function fallbackFor(store, item, zoneId) {
  const worn = item.condition === "worn";
  // The item name plus the donor's own words ("kids picture books, good").
  const name = `${item.name || ""} ${item.donor_note || ""}`.toLowerCase();
  const mentions = (list) => (list || []).some((w) => name.includes(w));
  const fits = (n) =>
    (n.fallback || n.accepts_general) &&
    (!n.fallback_categories || n.fallback_categories.includes(item.category)) &&
    (!n.requires_words || mentions(n.requires_words)) &&
    !mentions(n.excludes_words) && // e.g. animal shelters: no pillows, comforters or down
    (!n.season_end || n.season_end >= new Date().toISOString().slice(0, 10)) && // e.g. Materials for the Arts: computers, office chairs only
    (worn ? n.accepts_worn : !n.accepts_worn);
  // A site that specializes in this kind of item (prefer_words, e.g. "kids" books) goes first, then priority.
  const rank = (n) => (mentions(n.prefer_words) ? -100 : 0) + (n.priority ?? 5);
  const byPriority = (a, b) => rank(a) - rank(b);
  const local = store.filter("nonprofits", (n) => fits(n) && n.zone_id === zoneId).sort(byPriority);
  if (local.length) return local[0];
  return store.filter("nonprofits", (n) => fits(n) && !n.zone_id).sort(byPriority)[0] || null;
}

/** Progress for a drive (needs grouped by drive name). */
export function driveProgress(store) {
  const drives = {};
  for (const n of store.filter("needs", (x) => x.active && x.drive)) {
    const d = (drives[n.drive] ||= { name: n.drive, needed: 0, received: 0, pledged: 0, deadline: n.deadline, nonprofits: new Set() });
    d.needed += n.qty_needed;
    d.received += n.qty_received;
    d.pledged += n.qty_pledged;
    if (n.deadline > d.deadline) d.deadline = n.deadline;
    d.nonprofits.add(store.get("nonprofits", n.nonprofit_id)?.name);
  }
  return Object.values(drives).map((d) => ({ ...d, nonprofits: [...d.nonprofits] }));
}

/**
 * A ready-to-send email asking a nonprofit whether they'll take an item that's
 * close to, but not on, their needs list. Returns subject/body plus a mailto: link
 * (tappable from an SMS or a web page, opens a pre-filled draft).
 */
export function inquiryEmail({ item, need, nonprofit, zoneName, from = "donor" }) {
  const qty = item.quantity > 1 ? `${item.quantity} ` : "a ";
  const cond = item.condition ? ` (${String(item.condition).replace("_", " ")} condition)` : "";
  const subject = `Would you accept ${qty}${item.name}?`;
  const intro =
    from === "coordinator"
      ? `I coordinate neighborhood donation pickups${zoneName ? ` in ${zoneName}` : ""}. A neighbor has offered ${qty}${item.name}${cond}.`
      : `I'm a neighbor${zoneName ? ` in ${zoneName}` : ""} with ${qty}${item.name}${cond} I'd like to donate.`;
  const body = [
    "Hi,",
    "",
    `${intro} I saw you're collecting ${needSummary(need)}. Would you be able to use this too?`,
    "",
    "If so, it can be dropped off during your donation hours or brought by a volunteer on our next neighborhood pickup.",
    "",
    "Thank you!",
  ].join("\n");
  const mailto = nonprofit?.email
    ? `mailto:${nonprofit.email}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`
    : null;
  return { subject, body, mailto };
}
