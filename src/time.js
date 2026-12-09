// New York time helpers. Pickup days, signup cutoffs and driver-link expiry are
// all New York wall-clock rules, so never compare against UTC dates.
//
// Dates are plain "YYYY-MM-DD" strings; wall-clock times are "YYYY-MM-DDTHH:MM"
// strings in New York time, which sort correctly as text.
export const TZ = "America/New_York";

let override = null;
/** Current time. Tests (and the walkthrough) can pin it with setNow(). */
export const now = () => (override ? new Date(override) : new Date());
export const setNow = (d) => { override = d ? new Date(d) : null; };

const fmt = new Intl.DateTimeFormat("en-US", {
  timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});

/** New York wall clock for an instant: { date: "YYYY-MM-DD", time: "HH:MM", stamp: "YYYY-MM-DDTHH:MM" }. */
export function nyClock(at = now()) {
  const p = Object.fromEntries(fmt.formatToParts(at).map((x) => [x.type, x.value]));
  const date = `${p.year}-${p.month}-${p.day}`;
  const time = `${p.hour}:${p.minute}`;
  return { date, time, stamp: `${date}T${time}` };
}

export const todayNY = (at = now()) => nyClock(at).date;

/** Day of week (0=Sun … 6=Sat) of a YYYY-MM-DD date. */
export const dowOf = (iso) => new Date(`${iso}T12:00:00Z`).getUTCDay();

export function addDays(iso, n) {
  const d = new Date(`${iso}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** Next date with the given weekday strictly after `iso`. */
export function nextDow(iso, dow) {
  let d = addDays(iso, 1);
  while (dowOf(d) !== dow) d = addDays(d, 1);
  return d;
}

/** Whole days from date a to date b (b - a). */
export const daysBetween = (a, b) => Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / 864e5);

/**
 * The signup cutoff for a run, as a New York wall-clock stamp: the last
 * cutoff weekday before the run date, at the cutoff hour (e.g. Thu 20:00 for Sat).
 */
export function cutoffStamp(zone, runDate) {
  const { dow, hour } = zone.signup_cutoff || { dow: (dowOf(runDate) + 5) % 7, hour: 20 };
  let d = addDays(runDate, -1);
  while (dowOf(d) !== dow) d = addDays(d, -1);
  return `${d}T${String(hour).padStart(2, "0")}:00`;
}

export const cutoffPassed = (zone, runDate, at = now()) => nyClock(at).stamp >= cutoffStamp(zone, runDate);

/** "Sat, Dec 12" for a YYYY-MM-DD date. */
export const fmtDate = (iso) =>
  new Date(`${iso.slice(0, 10)}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });

/** "Thu 8pm" for a cutoff stamp. */
export function fmtCutoff(stamp) {
  const [date, time] = stamp.split("T");
  const h = Number(time.slice(0, 2));
  const day = new Date(`${date}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "short", timeZone: "UTC" });
  return `${day} ${h % 12 || 12}${h < 12 ? "am" : "pm"}`;
}
