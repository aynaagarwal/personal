/**
 * Items for places that weren't open on pickup day wait at your place (status
 * at_hub, shown as "At your place"), then go out on a weekday
 * (out_for_delivery → delivered).
 * Delivered goes through markDelivered (thank-you text); a nonprofit turning
 * something down goes through markDeclined.
 */
import { markDelivered } from "./flow.js";

export const AT_HUB = ["at_hub", "out_for_delivery"];

/** Items waiting at your place or on their way, grouped by nonprofit. */
export function hubDeliveries(store) {
  const groups = new Map();
  for (const item of store.filter("items", (i) => AT_HUB.includes(i.status))) {
    const id = item.nonprofit_id || "unassigned";
    if (!groups.has(id)) groups.set(id, { nonprofit: store.get("nonprofits", id) || { id, name: "No nonprofit yet" }, items: [] });
    const need = item.need_id ? store.get("needs", item.need_id) : null;
    groups.get(id).items.push({ ...item, need_title: need?.title || "" });
  }
  return [...groups.values()]
    .map((g) => ({ ...g, items: g.items.sort((a, b) => a.name.localeCompare(b.name)), out: g.items.every((i) => i.status === "out_for_delivery") }))
    .sort((a, b) => a.nonprofit.name.localeCompare(b.nonprofit.name));
}

export function deliveryGroup(store, nonprofitId) {
  return hubDeliveries(store).find((g) => g.nonprofit.id === nonprofitId) || null;
}

/** Everything waiting at your place for this nonprofit is loaded for delivery. */
export function markOutForDelivery(store, nonprofitId) {
  const at = new Date().toISOString();
  const items = store.filter("items", (i) => i.nonprofit_id === nonprofitId && i.status === "at_hub");
  for (const i of items) store.update("items", i.id, { status: "out_for_delivery", out_for_delivery_at: at });
  return items.length;
}

/** The nonprofit received everything: thank-you texts via markDelivered. */
export function markAllDelivered(store, nonprofitId) {
  return store
    .filter("items", (i) => i.nonprofit_id === nonprofitId && AT_HUB.includes(i.status))
    .map((i) => markDelivered(store, i.id))
    .filter(Boolean);
}
