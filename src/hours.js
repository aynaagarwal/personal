// Receiving hours: turn "Mon–Fri 10am–4pm" style text into slots the app can reason about.
//   slots: [{ dow: 0–6 (Sunday = 0), open: "HH:MM", close: "HH:MM" }]
// Anything we can't be sure of is flagged rather than guessed:
//   needs_appointment: "by appointment", "call first", "schedule"
//   hours_unclear:     listings disagree, "confirm", no days or times we can read
import { addDays, dowOf, fmtDate, now, nyClock } from "./time.js";

const DAYS = { sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6 };
const DAY_RE = /\b(sun|mon|tue|wed|thu|fri|sat)[a-z]*\b/gi;
const TIME = String.raw`(?:noon|\d{1,2}(?::\d{2})?\s*(?:am|pm)?)`;
const RANGE_RE = new RegExp(String.raw`(${TIME})\s*[–-]\s*(${TIME})`, "gi");

const APPOINTMENT = /appointment|call first|\bschedule\b|\bcall\b/i;
const UNCLEAR = /listings? (differ|say)|other listings|page says|confirm|undated|\bdrive runs\b/i;

/** "9:30am" → minutes after midnight; a bare "3" takes am/pm from `hint`. */
function minutes(t, hint) {
  t = t.trim().toLowerCase();
  if (t === "noon") return 12 * 60;
  const [, h, m = "0", ap = hint] = t.match(/^(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$/) || [];
  if (h === undefined) return null;
  let hour = Number(h) % 12;
  if (ap === "pm") hour += 12;
  return hour * 60 + Number(m);
}
/** "16:30" → minutes after midnight (slots are stored as 24-hour times). */
const clock = (t) => {
  const [h, m] = String(t).split(":").map(Number);
  return h * 60 + (m || 0);
};
const hhmm = (min) => `${String(Math.floor(min / 60)).padStart(2, "0")}:${String(min % 60).padStart(2, "0")}`;

/** "Mon–Fri", "Tue & Thu", "Mon, Wed, Fri", "Daily", "Saturdays" → [dow…] */
function parseDays(text) {
  if (/\b(daily|every ?day)\b/i.test(text)) return [0, 1, 2, 3, 4, 5, 6];
  if (/\bweekdays\b/i.test(text)) return [1, 2, 3, 4, 5];
  if (/\bweekends\b/i.test(text)) return [0, 6];
  const out = new Set();
  const range = text.match(/\b(sun|mon|tue|wed|thu|fri|sat)[a-z]*\s*[–-]\s*(sun|mon|tue|wed|thu|fri|sat)[a-z]*\b/i);
  if (range) {
    const a = DAYS[range[1].toLowerCase()];
    const b = DAYS[range[2].toLowerCase()];
    for (let d = a; ; d = (d + 1) % 7) {
      out.add(d);
      if (d === b) break;
    }
  }
  for (const m of text.replace(range?.[0] || "\u0000", "").matchAll(DAY_RE)) out.add(DAYS[m[1].toLowerCase()]);
  return [...out].sort();
}

export function parseHours(text = "") {
  const raw = String(text || "");
  const plain = raw.replace(/\([^)]*\)/g, " "); // "(listings differ — call)" is a note, not hours
  const slots = [];
  let days = [];
  let last = 0;
  for (const m of plain.matchAll(RANGE_RE)) {
    const before = plain.slice(last, m.index);
    const found = parseDays(before);
    if (found.length) days = found;
    last = m.index + m[0].length;
    const endHint = (m[2].match(/(am|pm)/i) || [])[1]?.toLowerCase() || (m[2].trim().toLowerCase() === "noon" ? "pm" : undefined);
    const close = minutes(m[2], endHint);
    let open = minutes(m[1], (m[1].match(/(am|pm)/i) || [])[1]?.toLowerCase() || endHint);
    if (open !== null && close !== null && open >= close && !/(am|pm)/i.test(m[1])) open -= 12 * 60; // "11–5pm" → 11am
    if (open === null || close === null || open >= close) continue;
    for (const dow of days) slots.push({ dow, open: hhmm(open), close: hhmm(close) });
  }
  const needs_appointment = APPOINTMENT.test(raw);
  const hours_unclear = UNCLEAR.test(raw) || (!slots.length && !needs_appointment);
  return { receiving_hours: dedupe(slots), needs_appointment, hours_unclear };
}

function dedupe(slots) {
  const seen = new Set();
  return slots.filter((s) => {
    const k = `${s.dow}${s.open}${s.close}`;
    return seen.has(k) ? false : seen.add(k);
  }).sort((a, b) => a.dow - b.dow || a.open.localeCompare(b.open));
}

/** Fill receiving_hours and the flags on a nonprofit or drop-off site from its text, unless already set. */
export function withHours(np) {
  if (Array.isArray(np.receiving_hours)) return np;
  return { ...np, ...parseHours(np.dropoff_hours) };
}

const fmtTime = (t) => {
  const [h, m] = t.split(":").map(Number);
  if (h === 12 && !m) return "noon";
  return `${h % 12 || 12}${m ? `:${String(m).padStart(2, "0")}` : ""}${h < 12 ? "am" : "pm"}`;
};
export const fmtSlot = (s) => `${fmtTime(s.open)}–${fmtTime(s.close)}`;

/** The next few open times from now (New York time), skipping ones already over, e.g. ["Tue, Dec 15 10am–4pm", …]. */
export function nextOpenings(np, at = now(), count = 3) {
  const { date: today, time } = nyClock(at);
  const slots = np.receiving_hours || [];
  const out = [];
  for (let i = 0; i < 14 && out.length < count; i++) {
    const date = addDays(today, i);
    for (const s of slots.filter((x) => x.dow === dowOf(date) && (i > 0 || x.close > time))) if (out.length < count) out.push(`${fmtDate(date)} ${fmtSlot(s)}`);
  }
  return out;
}

/**
 * Can the driver drop this place's items off on the run day itself?
 * Only when its hours are clear, no appointment is needed, and it's open for
 * at least half an hour after the pickup window ends.
 */
export function receivesOnRunDay(np, run) {
  if (!np || np.needs_appointment || np.hours_unclear) return false;
  const window = parseHours(`${["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][dowOf(run.date)]} ${String(run.window).replace(/^\w+ /, "")}`).receiving_hours[0];
  if (!window) return false;
  const arrive = clock(window.close) + 30; // half an hour to drive over after the last stop
  return (np.receiving_hours || []).some((s) => s.dow === dowOf(run.date) && clock(s.close) - Math.max(clock(s.open), arrive) >= 30);
}
