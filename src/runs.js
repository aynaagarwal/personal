// Pickup runs: creation, capacity, signup cutoffs and which runs a donor can book.
import crypto from "node:crypto";
import { now, todayNY, nextDow, cutoffPassed } from "./time.js";

/** Coordination settings every zone has; a zone can override any of them. */
export const ZONE_DEFAULTS = {
  delivery_model: "hub", // "hub": pickups go to a hub, are sorted and checked, then one batched weekday delivery per nonprofit. "same_day": straight to nonprofits.
  capacity_units: 30, // per run: bag or box = 1 unit, small furniture = 4
  pickup_allows_large: false, // large furniture on volunteer pickups
};

/** Weeks of pickup days a donor can book into. */
export const HORIZON_WEEKS = 3;

// Units a run's vehicle space is measured in.
export const SIZE_UNITS = { bag: 1, box: 1, small_furniture: 4, large: 8 };
export const SIZES = Object.keys(SIZE_UNITS);

/** Random, unguessable token for a run's driver link. */
export const runToken = () => crypto.randomBytes(12).toString("base64url");

export const newRun = (zone, date) => ({
  zone_id: zone.id,
  date,
  window: zone.pickup_window,
  volunteer_ids: [],
  backup_ids: [],
  confirmations: {}, // volunteerId → "yes" | "no" | null (asked, waiting)
  backup_requests: {}, // volunteerId → "asked" | "joined" | "covered"
  capacity_stops: 15,
  capacity_units: zone.capacity_units ?? ZONE_DEFAULTS.capacity_units,
  token: runToken(),
  status: "scheduled",
});

/**
 * Vehicle space an item takes. Bags and boxes count once per item line
 * ("2 coats" fit in one bag); furniture counts per piece.
 */
export function unitsFor(item) {
  const size = item.size || "bag";
  const per = SIZE_UNITS[size] ?? 1;
  return size === "bag" || size === "box" ? per : per * (item.quantity || 1);
}

// Items that still take space on a run (not ones that were skipped, missed or turned down).
const ON_RUN = new Set(["pickup_scheduled", "picked_up", "at_hub", "out_for_delivery", "delivered"]);

export function runLoad(store, run, { exceptDonor = null } = {}) {
  const items = store.filter("items", (i) => i.run_id === run.id && ON_RUN.has(i.status) && i.donor_id !== exceptDonor);
  return { stops: new Set(items.map((i) => i.donor_id)).size, units: items.reduce((s, i) => s + unitsFor(i), 0) };
}

/** Can this donor add `units` to the run? A donor already on the run doesn't add a stop. */
export function hasRoom(store, run, units, donorId = null) {
  const onRun = donorId && store.filter("items", (i) => i.run_id === run.id && ON_RUN.has(i.status) && i.donor_id === donorId);
  const load = runLoad(store, run);
  const extraStop = onRun?.length ? 0 : 1;
  return load.stops + extraStop <= (run.capacity_stops ?? 15) && load.units + units <= (run.capacity_units ?? ZONE_DEFAULTS.capacity_units);
}

/** Make sure the zone has one scheduled run for each pickup day in the booking horizon. */
export function ensureRuns(store, zone, at = now(), from = null) {
  let d = from && from > todayNY(at) ? from : todayNY(at);
  for (let w = 0; w < HORIZON_WEEKS; w++) {
    d = nextDow(d, zone.pickup_day);
    if (!store.find("runs", (r) => r.zone_id === zone.id && r.date === d && r.status !== "cancelled")) {
      store.insert("runs", newRun(zone, d), "run");
    }
  }
}

/**
 * Runs a donor can still book: upcoming, signup cutoff not passed, room for
 * their items. Sorted by date; at most `limit`.
 */
export function eligibleRuns(store, zone, { units = 1, donorId = null, after = null, limit = 2, at = now() } = {}) {
  ensureRuns(store, zone, at, after);
  const today = todayNY(at);
  return store
    .filter("runs", (r) => r.zone_id === zone.id && r.status === "scheduled" && r.date > today && (!after || r.date > after))
    .filter((r) => !cutoffPassed(zone, r.date, at) && hasRoom(store, r, units, donorId))
    .sort((a, b) => a.date.localeCompare(b.date))
    .slice(0, limit);
}
