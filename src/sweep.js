/**
 * Follow up on drop-off pledges that went quiet (no DONE).
 *   2 days: one reminder with the address and hours again.
 *   7 days: expire the pledge (pledge_expired), release qty_pledged, one short text.
 * Each item records when its text went out, so running this hourly never sends twice.
 * Opted-out donors get no texts (their pledges still expire so the need reopens).
 */
import { now } from "./time.js";

const DAY = 24 * 60 * 60 * 1000;
export const REMIND_AFTER_DAYS = 2;
export const EXPIRE_AFTER_DAYS = 7;
export const EXPIRED_TEXT = "No worries, we've released this one. Send a photo anytime.";

const pledgedAt = (i) => new Date(i.pledged_at || i.updated_at || i.created_at).getTime();

function whereToBring(store, items) {
  const byNp = new Map();
  for (const i of items) {
    if (!byNp.has(i.nonprofit_id)) byNp.set(i.nonprofit_id, []);
    byNp.get(i.nonprofit_id).push(i.name);
  }
  return [...byNp.entries()]
    .map(([id, names]) => {
      const np = store.get("nonprofits", id);
      return np ? [`📍 ${np.name}`, np.address, `Hours: ${np.dropoff_hours}`, `(${names.join(", ")})`].filter(Boolean).join("\n") : "";
    })
    .filter(Boolean)
    .join("\n\n");
}

/** Returns the texts to send: [{phone, text, kind}]. */
export function sweep(store, at = now()) {
  const t = at.getTime();
  const iso = at.toISOString();
  const pledged = store.filter("items", (i) => i.status === "dropoff_pledged");
  const byDonor = new Map();
  for (const i of pledged) {
    if (!byDonor.has(i.donor_id)) byDonor.set(i.donor_id, []);
    byDonor.get(i.donor_id).push(i);
  }
  const out = [];
  for (const [donorId, items] of byDonor) {
    const donor = store.get("donors", donorId);
    if (!donor) continue;
    const quiet = !donor.opted_out;

    const expired = items.filter((i) => t - pledgedAt(i) >= EXPIRE_AFTER_DAYS * DAY);
    for (const i of expired) {
      if (i.need_id) {
        const need = store.get("needs", i.need_id);
        if (need) store.update("needs", need.id, { qty_pledged: Math.max(0, need.qty_pledged - (i.quantity || 1)) });
      }
      store.update("items", i.id, { status: "pledge_expired", expired_at: iso, ...(quiet ? { expired_notice_at: iso } : {}) });
    }
    if (expired.length && quiet) out.push({ phone: donor.phone, text: EXPIRED_TEXT, kind: "pledge_expired" });

    const due = items.filter((i) => !expired.includes(i) && !i.dropoff_reminder_at && t - pledgedAt(i) >= REMIND_AFTER_DAYS * DAY);
    if (due.length && quiet) {
      for (const i of due) store.update("items", i.id, { dropoff_reminder_at: iso });
      out.push({
        phone: donor.phone,
        text: `Just a friendly reminder about your drop-off:\n${whereToBring(store, due)}\n\nReply DONE once you've dropped it off, or no worries if plans changed.`,
        kind: "dropoff_reminder",
      });
    }

    // Nothing left to drop off: stop waiting for DONE.
    if (expired.length && expired.length === items.length) {
      const convo = store.find("conversations", (c) => c.phone === donor.phone);
      if (convo?.state === "dropoff_pledged") store.update("conversations", convo.id, { state: "done" });
    }
  }
  return out;
}

/** Drop-offs we expect in the next 7 days (live pledges), per nonprofit. */
export function expectedDropoffs(store) {
  const rows = new Map();
  for (const i of store.filter("items", (x) => x.status === "dropoff_pledged")) {
    const np = store.get("nonprofits", i.nonprofit_id);
    const key = np?.id || "none";
    if (!rows.has(key)) rows.set(key, { nonprofit: np || { name: "—" }, items: 0, pieces: 0, reminded: 0 });
    const r = rows.get(key);
    r.items += 1;
    r.pieces += i.quantity || 1;
    if (i.dropoff_reminder_at) r.reminded += 1;
  }
  return [...rows.values()].sort((a, b) => b.pieces - a.pieces);
}
