// The driver link: /driver/:runId/:token. Drivers get only their own run,
// with no admin password, until 11:59pm New York time on the run date.
import crypto from "node:crypto";
import { now, todayNY } from "./time.js";
import { BRAND } from "./flow.js";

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

/** Google Maps route through the stops, ending at the hub (hub zones) or the nonprofits (same-day zones). */
export function routeUrl(store, run, zone, stops) {
  const ends = zone.delivery_model === "same_day"
    ? [...new Set(store.filter("items", (i) => i.run_id === run.id).map((i) => i.nonprofit_id))].map((id) => store.get("nonprofits", id)?.address).filter(Boolean)
    : [zone.hub?.address].filter(Boolean);
  const points = [...stops.map((s) => `${s.street} ${s.zip || ""}`.trim()), ...ends];
  return "https://www.google.com/maps/dir/" + points.map((a) => encodeURIComponent(a)).join("/");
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

/** Hub zones: everything picked up on this run is now at the hub. */
export function unloadedAtHub(store, run) {
  const items = store.filter("items", (i) => i.run_id === run.id && i.status === "picked_up");
  for (const i of items) store.update("items", i.id, { status: "at_hub", at_hub_at: now().toISOString() });
  return items.length;
}

export const driverPath = (run) => `/driver/${run.id}/${run.token}`;
