// Need-led matching: an item goes to an open nonprofit need first, a general
// reuse partner second, and a "here's how to recycle it" answer last.
import { CONDITIONS, RESTRICTED } from "./categories.js";

const CONDITION_RANK = Object.fromEntries(CONDITIONS.map((c, i) => [c, CONDITIONS.length - i])); // new=4 ... worn=1

export function meetsCondition(condition, min) {
  if (!min) return true;
  if (!condition) return true; // unknown: let the nonprofit decide at review
  return CONDITION_RANK[condition] >= CONDITION_RANK[min];
}

export function remaining(need) {
  return Math.max(0, need.qty_needed - need.qty_received - need.qty_pledged);
}

/**
 * @returns {{type: 'need'|'general'|'recycle'|'restricted', need?, nonprofit?, message: string}}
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
      if (np?.zone_id === zoneId) score += 10; // same neighborhood first
      if (n.drive) score += 3; // active drives get priority
      const daysLeft = n.deadline ? (Date.parse(n.deadline) - Date.parse(today)) / 864e5 : 90;
      score += Math.max(0, 3 - daysLeft / 10); // urgent needs float up
      score += Math.min(2, remaining(n) / n.qty_needed * 2); // least-filled needs float up
      return { need: n, nonprofit: np, score };
    })
    .sort((a, b) => b.score - a.score);

  if (candidates.length) {
    const { need, nonprofit } = candidates[0];
    return { type: "need", need, nonprofit, message: `${nonprofit.name} needs this: "${need.title}"` };
  }

  if (item.condition !== "worn") {
    const general = store.find("nonprofits", (n) => n.accepts_general);
    if (general) {
      return { type: "general", nonprofit: general, message: `No neighborhood drive needs this right now, but ${general.name} can put it to use.` };
    }
  }

  return {
    type: "recycle",
    message: item.category.startsWith("clothing") || item.category === "coats_winter" || item.category === "linens_bedding" || item.category === "shoes"
      ? "This one's a bit too worn for our partners, but textiles shouldn't go in the trash — drop it at a textile recycling bin (many NYC greenmarkets have one)."
      : "None of our partners can use this right now. Try your local Buy Nothing group, or check DSNY's donation and recycling guide before tossing it.",
  };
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
