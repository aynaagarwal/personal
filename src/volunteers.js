/**
 * Driver confirmations and backups for pickup runs.
 *
 * run.confirmations   { volId: "yes" | "no" | null }   null = asked, no answer yet
 * run.backup_requests { volId: "pending" | "joined" | "covered" | "no" }
 *
 * Every function returns the texts to send ([{phone, text}]); the caller sends them.
 */
import { fmtDate, todayNY } from "./time.js";

export const DRIVERS_NEEDED = 2;

const YES = /^(yes|y|yep|yeah|yup|sure|ok|okay|confirm(ed)?|i'?m in|count me in)\b/i;
const NO = /^(no|n|nope|nah|can'?t|cannot|sorry|i can'?t)\b/i;

const zoneName = (store, run) => store.get("zones", run.zone_id)?.name || "your";
const when = (run) => `${fmtDate(run.date)}, ${run.window.replace(/^\w+ /, "")}`;

/** Drivers who said YES. */
export const confirmedCount = (run) => run.volunteer_ids.filter((id) => run.confirmations?.[id] === "yes").length;

/** Text every assigned driver who hasn't answered yet. */
export function askDriversToConfirm(store, runId) {
  const run = store.get("runs", runId);
  if (!run) return [];
  const confirmations = { ...(run.confirmations || {}) };
  const out = [];
  for (const id of run.volunteer_ids) {
    if (confirmations[id] === "yes") continue;
    const vol = store.get("volunteers", id);
    if (!vol) continue;
    confirmations[id] = null;
    out.push({ phone: vol.phone, text: `Reply YES to confirm your ${zoneName(store, run)} pickup on ${fmtDate(run.date)}, or NO if you can't make it.` });
  }
  store.update("runs", run.id, { confirmations });
  return out;
}

/** Ask backups to fill the open driver spots. */
export function textBackups(store, runId) {
  const run = store.get("runs", runId);
  if (!run || run.volunteer_ids.length >= DRIVERS_NEEDED) return [];
  const requests = { ...(run.backup_requests || {}) };
  const out = [];
  for (const id of run.backup_ids || []) {
    if (run.volunteer_ids.includes(id) || ["no", "joined"].includes(requests[id])) continue;
    const vol = store.get("volunteers", id);
    if (!vol) continue;
    requests[id] = "pending";
    out.push({ phone: vol.phone, text: `Can you drive the ${zoneName(store, run)} pickup on ${when(run)}? Reply YES to take the spot.` });
  }
  store.update("runs", run.id, { backup_requests: requests });
  return out;
}

/** The earliest upcoming run where this volunteer owes us an answer. */
function pendingFor(store, volId) {
  const today = todayNY();
  const runs = store
    .filter("runs", (r) => r.status === "scheduled" && r.date >= today)
    .sort((a, b) => a.date.localeCompare(b.date));
  for (const run of runs) {
    if (run.volunteer_ids.includes(volId) && run.confirmations?.[volId] === null) return { run, kind: "confirm" };
    if (run.backup_requests?.[volId] === "pending") return { run, kind: "backup" };
  }
  return null;
}

/**
 * An inbound text from a volunteer who owes us a YES/NO.
 * Returns null when it isn't one (then the donor flow handles the text), else
 * { reply, notices: [{phone, text}] }.
 */
export function volunteerReply(store, phone, text) {
  const vol = store.find("volunteers", (v) => v.phone === phone);
  if (!vol) return null;
  const body = String(text || "").trim();
  const yes = YES.test(body);
  const no = !yes && NO.test(body);
  if (!yes && !no) return null;
  const pending = pendingFor(store, vol.id);
  if (!pending) return null;
  const { run, kind } = pending;
  const zone = zoneName(store, run);

  if (kind === "confirm") {
    const confirmations = { ...run.confirmations, [vol.id]: yes ? "yes" : "no" };
    if (yes) {
      store.update("runs", run.id, { confirmations });
      return { reply: `Thanks, ${vol.name}! You're confirmed for the ${zone} pickup on ${when(run)}. We'll send your driver link that morning.`, notices: [] };
    }
    // NO frees their spot.
    store.update("runs", run.id, { confirmations, volunteer_ids: run.volunteer_ids.filter((id) => id !== vol.id) });
    return { reply: `Thanks for letting us know, ${vol.name}. We'll find someone to cover the ${zone} pickup on ${fmtDate(run.date)}.`, notices: [] };
  }

  // Backup request
  const requests = { ...run.backup_requests };
  if (no) {
    requests[vol.id] = "no";
    store.update("runs", run.id, { backup_requests: requests });
    return { reply: "No problem, thanks for letting us know!", notices: [] };
  }
  if (run.volunteer_ids.length >= DRIVERS_NEEDED) {
    requests[vol.id] = "covered";
    store.update("runs", run.id, { backup_requests: requests });
    return { reply: `Thank you! The ${zone} pickup on ${fmtDate(run.date)} is already covered, so you're off the hook this time.`, notices: [] };
  }
  requests[vol.id] = "joined";
  const volunteer_ids = [...run.volunteer_ids, vol.id];
  const confirmations = { ...run.confirmations, [vol.id]: "yes" };
  const notices = [];
  if (volunteer_ids.length >= DRIVERS_NEEDED) {
    for (const [id, state] of Object.entries(requests)) {
      if (state !== "pending") continue;
      requests[id] = "covered";
      const other = store.get("volunteers", id);
      if (other) notices.push({ phone: other.phone, text: `The ${zone} pickup on ${fmtDate(run.date)} is covered, thanks! We'll ask again next time.` });
    }
  }
  store.update("runs", run.id, { volunteer_ids, confirmations, backup_requests: requests });
  return { reply: `You're on! You're driving the ${zone} pickup on ${when(run)}. We'll send your driver link that morning. Thank you!`, notices };
}
