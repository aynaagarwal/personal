// Settings the coordinator sets once from the dashboard (one row).
//   home_address: where items wait between pickup day and weekday deliveries.
//                 Shown only on the driver link and the deliveries page, never to donors.
export function getSettings(store) {
  return store.all("settings")[0] || store.insert("settings", { home_address: "" }, "set");
}
export function updateSettings(store, patch) {
  const s = getSettings(store);
  return store.update("settings", s.id, patch);
}
