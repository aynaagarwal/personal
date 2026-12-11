// The driver link: /driver/:runId/:token. Drivers get only their own run,
// with no admin password, until 11:59pm New York time on the run date.
import crypto from "node:crypto";
import { now, todayNY } from "./time.js";
import { BRAND, markDelivered } from "./flow.js";
import { receivesOnRunDay, fmtSlot } from "./hours.js";
import { dowOf } from "./time.js";
import { getSettings } from "./settings.js";

/** { run, zone } for a valid, unexpired link; otherwise { status: 404 | 410 }. */
export function openDriverLink(store, runId, token, at = now()) {
  const run = store.get("runs", runId);
  if (!run?.token || !safeEqual(String(token || ""), run.token)) return { status: 404 };
  if (todayNY(at) > run.date) return { status: 410 };
  return { run, zone: store.get("zones", run.zone_id) };
}

function safeEqual(a, b) {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

/** Split "412 5th Ave Apt 2" into street and apartment. */
export function splitApt(address = "") {
  const m = String(address).match(/^(.*?)[,\s]+((?:apt|apartment|unit|ste|suite|fl|floor|#)\.?\s*[\w-]+.*)$/i);
  return m ? { street: m[1].trim(), apt: m[2].trim() } : { street: String(address).trim(), apt: "" };
}

// Items a driver still deals with on the route (picked-up ones stay listed, greyed out).
const ON_ROUTE = new Set(["pickup_scheduled", "picked_up", "not_found", "at_hub", "declined"]);

/** Stops in route order: only what the driver needs, nothing else about the donor. */
export function driverStops(store, run) {
  const byDonor = {};
  for (const i of store.filter("items", (x) => x.run_id === run.id && ON_ROUTE.has(x.status))) (byDonor[i.donor_id] ||= []).push(i);
  return Object.entries(byDonor)
    .map(([donorId, items]) => {
      const d = store.get("donors", donorId);
      return {
        donor_id: donorId,
        name: d.name || "Neighbor",
        ...splitApt(d.address),
        zip: d.zip,
        handoff: items.some((i) => i.handoff),
        items: items.map((i) => ({ id: i.id, name: i.name, quantity: i.quantity, size: i.size, status: i.status })),
      };
    })
    .sort((a, b) => `${a.zip}${a.street}`.localeCompare(`${b.zip}${b.street}`));
}

/**
 * Where this run's items go after the last stop:
 *   today: places open on the run day (after the pickup window), delivered on the way home
 *   home:  everything else waits at your place for a weekday delivery
 */
export function runDestinations(store, run) {
  const items = store.filter("items", (i) => i.run_id === run.id && ["pickup_scheduled", "picked_up", "delivered"].includes(i.status));
  const today = new Map();
  const home = [];
  for (const i of items) {
    const np = store.get("nonprofits", i.nonprofit_id);
    if (np && receivesOnRunDay(np, run)) {
      if (!today.has(np.id)) today.set(np.id, { nonprofit: np, hours: todaysHours(np, run), items: [] });
      today.get(np.id).items.push(i);
    } else home.push(i);
  }
  return { today: [...today.values()], home };
}
const todaysHours = (np, run) => (np.receiving_hours || []).filter((s) => s.dow === dowOf(run.date)).map(fmtSlot).join(", ");

/** Google Maps route: the stops, then places open today, then home if anything waits for a weekday. */
export function routeUrl(store, run, zone, stops) {
  const { today, home } = runDestinations(store, run);
  const homeAddress = getSettings(store).home_address;
  const ends = [...today.map((d) => d.nonprofit.address), ...(home.length && homeAddress ? [homeAddress] : [])].filter(Boolean);
  const points = [...stops.map((s) => `${s.street} ${s.zip || ""}`.trim()), ...ends];
  return "https://www.google.com/maps/dir/" + points.map((a) => encodeURIComponent(a)).join("/");
}

/** Dropped this place's items off on the way home: thank-you texts go out now. */
export function deliveredToday(store, run, nonprofitId) {
  return store
    .filter("items", (i) => i.run_id === run.id && i.nonprofit_id === nonprofitId && i.status === "picked_up")
    .map((i) => markDelivered(store, i.id))
    .filter(Boolean);
}

/** Driver actions at a stop. Each returns a text for the donor, or null. */
export function pickedUp(store, run, donorId) {
  for (const i of store.filter("items", (x) => x.run_id === run.id && x.donor_id === donorId && x.status === "pickup_scheduled")) {
    store.update("items", i.id, { status: "picked_up", picked_up_at: now().toISOString() });
  }
  return null;
}

export function onMyWay(store, run, donorId) {
  const items = store.filter("items", (x) => x.run_id === run.id && x.donor_id === donorId && x.status === "pickup_scheduled");
  if (!items.some((i) => i.handoff)) return null;
  for (const i of items) store.update("items", i.id, { on_my_way_at: now().toISOString() });
  return { phone: store.get("donors", donorId).phone, text: `Your ${BRAND} driver is about 10 minutes away.` };
}

/** Home: everything still in the car waits at your place for a weekday delivery. */
export function droppedAtHome(store, run) {
  const items = store.filter("items", (i) => i.run_id === run.id && i.status === "picked_up");
  for (const i of items) store.update("items", i.id, { status: "at_hub", at_hub_at: now().toISOString() });
  return items.length;
}

export const driverPath = (run) => `/driver/${run.id}/${run.token}`;
