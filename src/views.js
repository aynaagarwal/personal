// Server-rendered HTML (no build step). Every page is a plain function.
import { CATEGORIES, CONDITIONS } from "./categories.js";
import { BRAND, pickupSchedule } from "./flow.js";
import { remaining, inquiryEmail } from "./match.js";
import { runLoad } from "./runs.js";
import { nextOpenings, fmtSlot } from "./hours.js";

export const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

const fmtDate = (iso) => (iso ? new Date(`${iso.slice(0, 10)}T12:00:00`).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" }) : "");

export function layout(title, body, { nav = true } = {}) {
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)} · ${esc(BRAND)}</title><link rel="stylesheet" href="/style.css"></head>
<body>${nav ? `<header class="top"><a class="brand" href="/">${esc(BRAND)}</a>
<nav><a href="/give">Give</a><a href="/simulator">SMS simulator</a><a href="/admin">Coordinator</a><a href="/admin/deliveries">Deliveries</a></nav></header>` : ""}
<main>${body}</main></body></html>`;
}

function bar(done, pledged, total) {
  const d = Math.min(100, (done / total) * 100);
  const p = Math.min(100 - d, (pledged / total) * 100);
  return `<div class="bar" role="img" aria-label="${done} received, ${pledged} pledged of ${total}"><span class="done" style="width:${d}%"></span><span class="pledged" style="width:${p}%"></span></div>`;
}

export function driveCards(drives) {
  if (!drives.length) return "";
  return `<div class="cards">${drives
    .map(
      (d) => `<article class="card"><h3>${esc(d.name)}</h3>
      ${bar(d.received, d.pledged, d.needed)}
      <p class="muted">${d.received} received · ${d.pledged} on the way · goal ${d.needed} · ends ${fmtDate(d.deadline)}</p>
      <p class="small">For ${d.nonprofits.map(esc).join(", ")}</p></article>`,
    )
    .join("")}</div>`;
}

export function home({ zones, drives, runs, smsNumber }) {
  return layout(
    "Give what you don't need",
    `<section class="hero">
      <h1>Don't toss it. Text it.</h1>
      <p class="lead">Send a photo of something you no longer need. We'll match it to a neighborhood nonprofit that's asking for it — then we pick it up, or you drop it off.</p>
      <p class="cta">${smsNumber ? `📱 Text a photo to <strong>${esc(smsNumber)}</strong>` : `📱 Text line coming soon — <a href="/simulator">try the simulator</a>`} &nbsp;or&nbsp; <a class="btn" href="/give">Give online</a></p>
    </section>
    <h2>Open drives near you</h2>
    ${driveCards(drives)}
    <h2>Pilot neighborhoods</h2>
    <div class="cards">${zones
      .map((z) => {
        const run = runs.find((r) => r.zone_id === z.id);
        return `<article class="card"><h3>${esc(z.name)}</h3><p class="muted">${esc(z.borough)} · zips ${z.zips.join(", ")}</p>
        <p>Next pickup: <strong>${run ? fmtDate(run.date) : "TBD"}</strong>, ${esc(z.pickup_window.replace(/^\w+ /, ""))}</p>
        <p class="small">${esc(z.pickup_instructions)}</p></article>`;
      })
      .join("")}</div>
    <p class="small muted">Not in one of these neighborhoods? Text your zip code and we'll let you know when we launch near you.</p>`,
  );
}

export function giveForm({ zones, error }) {
  return layout(
    "Give an item",
    `<h1>Give an item</h1>
    <p class="lead">Takes about a minute. We'll tell you right away where it can go.</p>
    ${error ? `<p class="error">${esc(error)}</p>` : ""}
    <form method="post" action="/give" enctype="multipart/form-data" class="form">
      <label>Photo <span class="muted">(optional but helps a lot)</span><input type="file" name="photo" accept="image/*" capture="environment"></label>
      <label>What is it? <textarea name="description" rows="2" placeholder="e.g. 2 kids winter coats, size 6 and 8"></textarea></label>
      <label>Condition
        <select name="condition"><option value="">—</option>${CONDITIONS.map((c) => `<option value="${c}">${c.replace("_", " ")}</option>`).join("")}</select></label>
      <label>Zip code <input name="zip" inputmode="numeric" pattern="\\d{5}" required placeholder="11215"></label>
      <label>First name <span class="muted">(optional, so your driver and the nonprofit know who to thank)</span><input name="first_name" autocomplete="given-name"></label>
      <label>Mobile number <span class="muted">(for pickup reminders and to tell you where it went)</span><input name="phone" type="tel" required placeholder="(917) 555-0123"></label>
      <fieldset><legend>How should it get there?</legend>
        <label class="inline"><input type="radio" name="delivery" value="pickup" checked> Pickup <span class="muted">(once a week for now: ${zones.map((z) => `${esc(pickupSchedule(z).replace(/ \(.*/, ""))} in ${esc(z.name)}`).join("; ")})</span></label>
        <label class="inline"><input type="radio" name="delivery" value="dropoff"> I'll drop it off myself <span class="muted">(any time during the nonprofit's hours)</span></label>
      </fieldset>
      <label>Street address + apt <span class="muted">(pickup only — used only for your pickup)</span><input name="address" placeholder="123 7th Ave, Apt 4B"></label>
      <button class="btn" type="submit">Find where it's needed</button>
    </form>
    <p class="small muted">Pilot neighborhoods: ${zones.map((z) => esc(z.name)).join(" · ")}</p>`,
  );
}

export function giveResult({ lines, delivery, run, zone, dropoffs, asks = [], orgs = [] }) {
  return layout(
    "Thank you",
    `<h1>Thank you, neighbor! 💛</h1>
    <ul class="results">${lines.map((l) => `<li>${esc(l)}</li>`).join("")}</ul>
    ${orgs.length ? `<div class="card"><h3>Where your donation goes</h3>${orgs.map((np) => `<p><strong>${esc(np.name)}</strong>${np.about ? `<br>${esc(np.about)}` : ""}${np.use ? `<br><span class="muted">How it's used:</span> ${esc(np.use)}` : ""}${np.address ? `<br>📍 ${esc(np.address)}` : ""}${np.website ? ` · <a href="${esc(np.website)}" target="_blank" rel="noopener">website</a>` : ""}</p>`).join("")}</div>` : ""}
    ${delivery === "pickup" && run ? `<div class="card"><h3>You're on the ${fmtDate(run.date)} pickup</h3><p>${esc(run.window)}</p><p>${esc(zone.pickup_instructions)}</p></div>` : ""}
    ${dropoffs?.length ? `<div class="card"><h3>Where to drop it off</h3>${dropoffs.map((np) => `<p><strong>${esc(np.name)}</strong><br>${esc(np.address)}<br>Hours: ${esc(np.dropoff_hours)}</p>`).join("")}</div>` : ""}
    ${asks.map((a) => `<div class="card"><h3>Ask first: ${esc(a.name)}</h3><p>It's close to what the nonprofit is collecting, but not on their list. We wrote an email you can send to check.</p><p><a class="btn" href="/ask/${a.id}">See contact info &amp; email draft</a></p></div>`).join("")}
    <p><a class="btn" href="/give">Give something else</a></p>`,
  );
}

export function simulatorPage({ smsNumber }) {
  return layout(
    "SMS simulator",
    `<h1>SMS simulator</h1>
    <p class="lead">Test the text-message flow exactly as a donor would${smsNumber ? ` (the real line is ${esc(smsNumber)})` : ""}. Try: <em>11215</em>, then a photo or "bag of kids winter coats".</p>
    <div class="phone">
      <div class="thread" id="thread"></div>
      <form id="composer">
        <label class="attach" title="Attach photo">📷<input type="file" id="photo" accept="image/*" hidden></label>
        <input id="text" autocomplete="off" placeholder="Text message">
        <button class="btn" type="submit">Send</button>
      </form>
      <p class="small muted" id="attached"></p>
    </div>
    <p class="small">Simulated number: <code id="who"></code> · <a href="#" id="reset">new donor</a></p>
    <script src="/simulator.js"></script>`,
  );
}

const STATUS_LABEL = {
  matched: "Matched (no plan yet)",
  pickup_scheduled: "Pickup scheduled",
  dropoff_pledged: "Drop-off pledged",
  picked_up: "Picked up",
  not_found: "Not found at pickup",
  at_hub: "At your place",
  out_for_delivery: "Out for delivery",
  pledge_expired: "Drop-off pledge expired",
  delivered: "Delivered",
  declined: "Declined",
  info_only: "Not accepted / recycle",
  inquiry: "Waiting on nonprofit",
};

export function adminPage({ store, drives, aiOn, twilioOn, expected = [], requests = [], settings = {} }) {
  const zones = store.all("zones");
  const items = [...store.all("items")].sort((a, b) => b.created_at.localeCompare(a.created_at));
  const runs = [...store.filter("runs", (r) => r.status !== "cancelled")].sort((a, b) => a.date.localeCompare(b.date));
  const donors = store.all("donors");
  const delivered = items.filter((i) => i.status === "delivered").reduce((s, i) => s + (i.quantity || 1), 0);
  const repeat = donors.filter((d) => new Set(store.filter("items", (i) => i.donor_id === d.id && i.status !== "info_only").map((i) => i.created_at.slice(0, 10))).size > 1).length;
  const accepted = items.filter((i) => i.status !== "info_only" && i.status !== "declined").length;
  const npName = (id) => store.get("nonprofits", id)?.name?.replace(/^Example: /, "") || "—";
  const zoneName = (id) => zones.find((z) => z.id === id)?.name || "—";

  return layout(
    "Coordinator",
    `<h1>Coordinator dashboard</h1>
    <p class="small">${aiOn ? "🤖 Claude photo recognition on" : "⚠️ Keyword classifier (set ANTHROPIC_API_KEY for photo recognition)"} · ${twilioOn ? "📱 Twilio live" : "📱 Twilio not configured — texts are simulated"}</p>
    <div class="stats">
      <div><b>${donors.filter((d) => d.zone_id).length}</b><span>donors in pilot zones</span></div>
      <div><b>${donors.filter((d) => d.waitlist).length}</b><span>waitlist (other zips)</span></div>
      <div><b>${items.length}</b><span>items offered</span></div>
      <div><b>${items.length ? Math.round((accepted / items.length) * 100) : 0}%</b><span>matched to a partner</span></div>
      <div><b><a href="/admin/deliveries">${items.filter((i) => ["at_hub", "out_for_delivery"].includes(i.status)).length}</a></b><span>at your place / out for delivery</span></div>
      <div><b>${delivered}</b><span>items delivered</span></div>
      <div><b>${repeat}</b><span>repeat donors</span></div>
    </div>

    <h2>Drives</h2>${driveCards(drives) || '<p class="muted">No drives yet.</p>'}

    <h2 id="home-base">Your home base</h2>
    <form method="post" action="/admin/settings" class="form inline-form">
      <input name="home_address" size="50" value="${esc(settings.home_address || "")}" placeholder="Your street address (only you see this)">
      <button>Save</button>
    </form>
    <p class="small muted">After a pickup, items for places that are open that day get dropped off on the way; everything else waits here for a weekday delivery. ${settings.home_address ? "" : '<span class="warn">Add it so the driver route ends at your place.</span>'}</p>
    ${hoursFlags(store)}

    <h2>Upcoming pickup runs</h2>
    <table><thead><tr><th>Zone</th><th>Date</th><th>Stops</th><th>Load</th><th></th></tr></thead><tbody>
    ${runs
      .map((r) => {
        const its = store.filter("items", (i) => i.run_id === r.id);
        const stops = new Set(its.map((i) => i.donor_id)).size;
        return `<tr><td>${esc(zoneName(r.zone_id))}</td><td>${fmtDate(r.date)} <span class="muted">${esc(r.window.replace(/^\w+ /, ""))}</span></td>
        <td>${stops}/${r.capacity_stops}</td><td>${runLoad(store, r).units}/${r.capacity_units} units<br><span class="small muted">${its.length} item${its.length === 1 ? "" : "s"}</span></td>
        <td class="actions"><a href="/admin/runs/${r.id}">Route sheet</a>
        <form method="post" action="/admin/runs/${r.id}/remind"><button title="Night-before reminder to donors on this run">Send reminders</button></form></td></tr>`;
      })
      .join("")}</tbody></table>

    <h2>Needs another option${requests.length ? ` <span class="bad">(${requests.length})</span>` : ""}</h2>
    <p class="small muted">Donors who said neither pickup nor drop-off works (option 3), with what would work for them. Text them if you can arrange something, then mark it handled. Their match stays open, and they can still reply 1 or 2.</p>
    ${requests.length ? `<table><thead><tr><th>Donor</th><th>Items</th><th>What would work</th><th>Asked</th><th></th></tr></thead><tbody>
    ${requests.map((r) => `<tr><td>${esc(r.donor?.name || "Neighbor")}<br><span class="small">${esc(r.donor?.phone)}</span><br><span class="small muted">${esc(zoneName(r.zone_id))}</span></td>
      <td class="small">${r.items.map((i) => `${i.quantity > 1 ? `${i.quantity} × ` : ""}${esc(i.name)} → ${esc(npName(i.nonprofit_id))}`).join("<br>")}</td>
      <td>“${esc(r.request)}”</td><td class="small">${new Date(r.at).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}</td>
      <td class="actions"><form method="post" action="/admin/donors/${r.donor?.id}/availability-handled"><button>Mark handled</button></form></td></tr>`).join("")}
    </tbody></table>` : '<p class="muted">None right now.</p>'}

    <h2>Drop-offs expected this week</h2>
    <p class="small muted">Donors who said they'd drop off themselves. They get one reminder after 2 days; after 7 days with no DONE the pledge is released.</p>
    ${expected.length ? `<table><thead><tr><th>Nonprofit</th><th>Items</th><th>Pieces</th><th>Reminded</th></tr></thead><tbody>
    ${expected.map((e) => `<tr><td>${esc(e.nonprofit.name.replace(/^Example: /, ""))}<br><span class="small muted">${esc(e.nonprofit.dropoff_hours || "")}</span></td><td>${e.items}</td><td>${e.pieces}</td><td>${e.reminded}</td></tr>`).join("")}
    </tbody></table>` : '<p class="muted">None right now.</p>'}

    <h2>Announce a Giving Saturday</h2>
    <form method="post" action="/admin/announce" class="form inline-form">
      <select name="zone_id">${zones.map((z) => `<option value="${z.id}">${esc(z.name)}</option>`).join("")}</select>
      <input name="text" size="70" value="Giving Saturday is this weekend! Our neighbors need winter coats & kids' boots. Anything to give? Reply with a photo.">
      <button class="btn">Text all donors in zone</button>
    </form>

    <h2>Incoming items</h2>
    <table><thead><tr><th>When</th><th>Item</th><th>Zone</th><th>Goes to</th><th>Status</th><th></th></tr></thead><tbody>
    ${items
      .slice(0, 100)
      .map(
        (i) => `<tr><td class="small">${new Date(i.created_at).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}</td>
        <td>${i.quantity > 1 ? `${i.quantity} × ` : ""}${esc(i.name)}<br><span class="small muted">${esc(CATEGORIES[i.category] || i.category)}${i.condition ? ` · ${esc(i.condition)}` : ""}${i.sizes ? ` · ${esc(i.sizes)}` : ""}${i.restricted ? ` · ⛔ ${esc(i.restricted)}` : ""}</span></td>
        <td class="small">${esc(zoneName(i.zone_id))}</td><td class="small">${esc(npName(i.nonprofit_id))}</td>
        <td class="small">${esc(STATUS_LABEL[i.status] || i.status)}</td>
        <td class="actions">${i.status === "inquiry" ? inquiryActions(store, i) : ""}${["pickup_scheduled", "dropoff_pledged", "picked_up", "at_hub", "out_for_delivery", "not_found", "matched"].includes(i.status) ? `<form method="post" action="/admin/items/${i.id}/delivered"><button>Delivered ✓</button></form><form method="post" action="/admin/items/${i.id}/declined"><button>Declined</button></form>` : ""}</td></tr>`,
      )
      .join("") || '<tr><td colspan="6" class="muted">Nothing yet — try the SMS simulator.</td></tr>'}</tbody></table>

    <h2>Nonprofit needs</h2>
    <table><thead><tr><th>Nonprofit</th><th>Need</th><th>Category</th><th>Progress</th><th>Deadline</th><th></th></tr></thead><tbody>
    ${store
      .all("needs")
      .map(
        (n) => `<tr class="${n.active ? "" : "muted"}"><td class="small">${esc(npName(n.nonprofit_id))}</td><td>${esc(n.title)}${n.drive ? `<br><span class="tag">${esc(n.drive)}</span>` : ""}</td>
        <td class="small">${esc(CATEGORIES[n.category])}</td><td>${bar(n.qty_received, n.qty_pledged, n.qty_needed)}<span class="small">${n.qty_received}+${n.qty_pledged}/${n.qty_needed} · ${remaining(n)} open</span></td>
        <td class="small">${fmtDate(n.deadline)}</td>
        <td class="actions"><form method="post" action="/admin/needs/${n.id}/toggle"><button>${n.active ? "Pause" : "Reopen"}</button></form></td></tr>`,
      )
      .join("")}</tbody></table>
    <details><summary>Add a need</summary>
    <form method="post" action="/admin/needs" class="form">
      <label>Nonprofit <select name="nonprofit_id">${store.all("nonprofits").map((n) => `<option value="${n.id}">${esc(n.name)}</option>`).join("")}</select></label>
      <label>What they need <input name="title" required placeholder="Kids' snow boots, sizes 10–4"></label>
      <label>Category <select name="category">${Object.entries(CATEGORIES).map(([k, v]) => `<option value="${k}">${esc(v)}</option>`).join("")}</select></label>
      <label>Quantity <input name="qty_needed" type="number" min="1" value="20"></label>
      <label>Minimum condition <select name="min_condition">${CONDITIONS.map((c) => `<option ${c === "good" ? "selected" : ""}>${c}</option>`).join("")}</select></label>
      <label>Deadline <input name="deadline" type="date"></label>
      <label>Accepted items <span class="muted">(comma-separated, e.g. "boots, snow boots, rain boots" — anything else in the category becomes an "ask first")</span><input name="accepts"></label>
      <label>Drive name <span class="muted">(optional — groups needs into a public drive with a progress bar)</span><input name="drive"></label>
      <button class="btn">Add need</button>
    </form></details>

    <h2>Fallback drop-off sites by neighborhood</h2>
    <p class="small muted">Where items go when no partner asked for them. Lowest number is tried first; textile recyclers only get worn items. ⚠️ = sources disagree, so call to confirm.</p>
    ${zones.map((z) => {
      const sites = store.filter("nonprofits", (n) => n.fallback && n.zone_id === z.id).sort((a, b) => (a.priority ?? 5) - (b.priority ?? 5));
      return `<h3>${esc(z.name)}</h3><table><thead><tr><th>#</th><th>Site</th><th>Takes</th><th>Hours &amp; how</th><th>Contact</th></tr></thead><tbody>
      ${sites.map((n) => `<tr><td>${n.priority ?? ""}</td><td><a href="${esc(n.website || "#")}" target="_blank" rel="noopener">${esc(n.name)}</a><br><span class="small muted">${esc(n.address)}</span>${n.about ? `<br><span class="small">${esc(n.about)} ${esc(n.use || "")}</span>` : ""}${n.verify ? `<br><span class="small warn">⚠️ ${esc(n.verify)}</span>` : ""}</td>
        <td class="small">${esc(n.takes || "")}${n.not_accepted ? `<br><span class="muted">Not: ${esc(n.not_accepted)}</span>` : ""}<br>${(n.fallback_categories || []).map((c) => `<span class="tag">${esc(CATEGORIES[c] || c)}</span>`).join(" ")}${n.accepts_worn ? ' <span class="tag">any condition</span>' : ""}</td>
        <td class="small">${esc(n.dropoff_hours)}${n.how ? `<br>${esc(n.how)}` : ""}</td>
        <td class="small">${n.phone ? esc(n.phone) : '<span class="warn">no phone found</span>'}${n.email ? `<br>${esc(n.email)}` : ""}</td></tr>`).join("")}
      </tbody></table>`;
    }).join("")}

    <h2>Recent outbound texts</h2>
    <ul class="small outbox">${[...store.all("outbox")].reverse().slice(0, 15).map((m) => `<li><code>${esc(m.phone)}</code> [${esc(m.status)}] ${esc(m.text)}</li>`).join("") || '<li class="muted">None yet.</li>'}</ul>
    <p><a href="/admin/export.csv">Download items CSV</a></p>`,
  );
}

/** Places whose hours need a phone call before you plan a delivery. */
function hoursFlags(store) {
  const flagged = store.filter("nonprofits", (n) => n.needs_appointment || n.hours_unclear);
  if (!flagged.length) return "";
  return `<details><summary class="warn">⚠️ ${flagged.length} place${flagged.length === 1 ? "" : "s"} need a call before delivering (by appointment, or hours unclear)</summary>
    <ul class="small">${flagged.map((n) => `<li><strong>${esc(n.name)}</strong>: ${esc(n.dropoff_hours || "no hours listed")} ${n.needs_appointment ? '<span class="tag">call first</span>' : ""}${n.hours_unclear ? '<span class="tag">hours unclear</span>' : ""}${n.phone ? ` · ${esc(n.phone)}` : ""}</li>`).join("")}</ul></details>`;
}

/** Next open times, or "Call first" when an appointment is needed. */
function whenOpen(np) {
  const next = nextOpenings(np);
  const call = np.needs_appointment ? `<strong class="warn">Call first${np.phone ? `: ${esc(np.phone)}` : ""}</strong>` : "";
  const unclear = np.hours_unclear ? ' <span class="tag">hours unclear, confirm</span>' : "";
  return `${call}${call && next.length ? "<br>" : ""}${next.length ? `Next open: ${next.map(esc).join(" · ")}` : call ? "" : esc(np.dropoff_hours || "call ahead")}${unclear}`;
}

const REASON_LABEL = { wet: "Wet", stained: "Stained", broken: "Broken", not_as_described: "Not as described" };
const SIZE_LABEL = { bag: "bag", box: "box", small_furniture: "small furniture", large: "large" };

export function driverPage({ run, zone, stops, mapsUrl, base, reasons, destinations = { today: [], home: [] }, homeAddress = "" }) {
  const picked = (items) => items.filter((i) => i.status === "picked_up").length;
  const homeLeft = destinations.home.filter((i) => i.status === "picked_up").length;
  const done = (st) => st.items.every((i) => i.status !== "pickup_scheduled");
  return layout(
    "Driver",
    `<h1>${esc(zone.name)} pickup</h1>
    <p class="lead">${fmtDate(run.date)} · ${esc(run.window.replace(/^\w+ /, ""))} · ${stops.length} stop${stops.length === 1 ? "" : "s"}</p>
    <p><a class="btn" href="${esc(mapsUrl)}" target="_blank" rel="noopener">Open route in Google Maps</a></p>
    <p class="small">${destinations.today.length ? `After the stops: drop off at ${destinations.today.map((d) => esc(d.nonprofit.name)).join(", ")} (open today), then ` : "After the stops, "}${destinations.home.length ? `head home${homeAddress ? ` (${esc(homeAddress)})` : ' <span class="warn">(add your home address on the dashboard)</span>'} with the rest for weekday delivery.` : "you're done."}</p>
    <ol class="stops driver">${stops.map((st) => `<li id="stop-${esc(st.donor_id)}" class="${done(st) ? "muted" : ""}">
      <strong>${esc(st.name)}</strong> · ${esc(st.street)}${st.apt ? ` · <strong>${esc(st.apt)}</strong>` : ""}${st.handoff ? ' <span class="tag">🤝 hand-off</span>' : ""}
      <ul>${st.items.map((i) => `<li>${i.quantity > 1 ? `${i.quantity} × ` : ""}${esc(i.name)} <span class="small muted">${esc(SIZE_LABEL[i.size] || "")} · ${esc(STATUS_LABEL[i.status] || i.status)}</span></li>`).join("")}</ul>
      ${st.items.some((i) => i.status === "pickup_scheduled") ? `<div class="actions">
        ${st.handoff ? `<form method="post" action="${base}/stops/${esc(st.donor_id)}/on_my_way"><button>On my way</button></form>` : ""}
        <form method="post" action="${base}/stops/${esc(st.donor_id)}/picked_up"><button class="btn">Picked up</button></form>
        <form method="post" action="${base}/stops/${esc(st.donor_id)}/not_found"><button>Not found</button></form>
        <form method="post" action="${base}/stops/${esc(st.donor_id)}/cant_take"><select name="reason" aria-label="Reason">${Object.keys(reasons).map((k) => `<option value="${k}">${esc(REASON_LABEL[k] || k)}</option>`).join("")}</select><button>Can't take</button></form>
      </div>` : ""}
    </li>`).join("") || '<li class="muted">No stops yet.</li>'}</ol>
    ${destinations.today.length ? `<h2>Drop off today</h2>${destinations.today.map((d) => `<section class="card" id="deliver-${esc(d.nonprofit.id)}">
      <h3>${esc(d.nonprofit.name)}</h3>
      <p class="small">${esc(d.nonprofit.address || "")} · open today ${esc(d.hours)}${d.nonprofit.phone ? ` · ${esc(d.nonprofit.phone)}` : ""}</p>
      <ul>${d.items.map((i) => `<li>${i.quantity > 1 ? `${i.quantity} × ` : ""}${esc(i.name)} <span class="small muted">${esc(STATUS_LABEL[i.status] || i.status)}</span></li>`).join("")}</ul>
      ${picked(d.items) ? `<form method="post" action="${base}/deliver/${esc(d.nonprofit.id)}"><button class="btn">Delivered here</button></form><p class="small muted">Each donor gets their thank-you text.</p>` : ""}
    </section>`).join("")}` : ""}
    ${destinations.home.length ? `<h2>Take home</h2><p class="small">${destinations.home.length} item${destinations.home.length === 1 ? "" : "s"} for places that aren't open today. They'll show up on the deliveries page for a weekday drop-off.</p>
    ${homeLeft ? `<form method="post" action="${base}/unloaded"><button class="btn">Dropped off at home</button></form>` : ""}` : ""}`,
    { nav: false },
  );
}

export function routeSheet({ store, run, driverUrl = "", sameDay = [], homeAddress = "" }) {
  const zone = store.get("zones", run.zone_id);
  const items = store.filter("items", (i) => i.run_id === run.id);
  const byDonor = {};
  for (const i of items) (byDonor[i.donor_id] ||= []).push(i);
  const stops = Object.entries(byDonor)
    .map(([donorId, its]) => ({ donor: store.get("donors", donorId), items: its }))
    .sort((a, b) => `${a.donor.zip}${a.donor.address}`.localeCompare(`${b.donor.zip}${b.donor.address}`));
  const destinations = [...new Set(items.map((i) => i.nonprofit_id))].map((id) => store.get("nonprofits", id)).filter(Boolean);
  const mapsUrl = "https://www.google.com/maps/dir/" + [...stops.map((s) => s.donor.address), ...destinations.filter((d) => sameDay.includes(d.id)).map((d) => d.address), ...(homeAddress ? [homeAddress] : [])].map((a) => encodeURIComponent(a || "")).join("/");

  return layout(
    "Route sheet",
    `<p class="noprint"><a href="/admin">← Dashboard</a> · <a href="#" onclick="print()">Print</a> · <a href="${mapsUrl}" target="_blank" rel="noopener">Open route in Google Maps</a>
    · <button type="button" onclick="navigator.clipboard.writeText(${esc(JSON.stringify(driverUrl))}).then(()=>this.textContent='Copied!')">Copy driver link</button></p>
    <p class="noprint small muted">The driver link shows only this run, needs no password and stops working after 11:59pm on ${fmtDate(run.date)}.</p>
    <h1>${esc(zone.name)} pickup — ${fmtDate(run.date)}</h1>
    <p>${esc(run.window)} · ${stops.length} stop${stops.length === 1 ? "" : "s"} · ${items.length} items</p>
    <p class="small">${esc(zone.pickup_instructions)}</p>
    <ol class="stops">${stops
      .map(
        (s) => `<li><strong>${esc(s.donor.address || "(address missing — text donor)")}</strong> <span class="muted small">${esc(s.donor.zip)} · ${esc(s.donor.phone)}</span>
        <ul>${s.items
          .map(
            (i) => `<li>${i.quantity > 1 ? `${i.quantity} × ` : ""}${esc(i.name)} → <em>${esc(store.get("nonprofits", i.nonprofit_id)?.name)}</em> <span class="small">[${esc(i.status)}]</span>
            <span class="noprint actions">${i.status === "pickup_scheduled" ? `<form method="post" action="/admin/items/${i.id}/picked_up"><button>Picked up</button></form>` : ""}${["pickup_scheduled", "picked_up"].includes(i.status) ? `<form method="post" action="/admin/items/${i.id}/delivered"><button>Delivered</button></form>` : ""}</span></li>`,
          )
          .join("")}</ul></li>`,
      )
      .join("")}</ol>
    <h2>Deliver to</h2>
    ${destinations.map((d) => `<p><strong>${esc(d.name)}</strong> — ${esc(d.address)} · ${esc(d.dropoff_hours)} · ${esc(d.phone || "")} ${esc(d.email || d.contact || "")}</p>`).join("")}`,
  );
}

function inquiryActions(store, item) {
  const need = store.get("needs", item.need_id);
  const nonprofit = store.get("nonprofits", item.nonprofit_id);
  const zone = store.get("zones", item.zone_id);
  const email = need && nonprofit ? inquiryEmail({ item, need, nonprofit, zoneName: zone?.name, from: "coordinator" }) : null;
  return `${email?.mailto ? `<a href="${esc(email.mailto)}">Email them</a> ` : ""}${nonprofit?.phone ? `<span class="small">${esc(nonprofit.phone)}</span> ` : ""}
    <form method="post" action="/admin/items/${item.id}/inquiry/yes"><button title="Texts the donor pickup/drop-off options">They said yes</button></form><form method="post" action="/admin/items/${item.id}/inquiry/no"><button title="Sends it to the general reuse partner and tells the donor">They said no</button></form>`;
}

export function askPage({ item, nonprofit, email, smsNumber }) {
  return layout(
    "Ask first",
    `<h1>Ask ${esc(nonprofit.name)} first</h1>
    <p class="lead">Your <strong>${esc(item.name)}</strong> is close to what they're collecting, but it isn't on their list yet. A quick email or call will tell you whether they can use it.</p>
    <div class="card">
      ${nonprofit.phone ? `<p>📞 <a href="tel:${esc(nonprofit.phone.replace(/[^\d+]/g, ""))}">${esc(nonprofit.phone)}</a></p>` : ""}
      ${nonprofit.email ? `<p>✉️ <a href="mailto:${esc(nonprofit.email)}">${esc(nonprofit.email)}</a></p>` : ""}
      ${nonprofit.dropoff_hours ? `<p class="small muted">Donation hours: ${esc(nonprofit.dropoff_hours)}</p>` : ""}
    </div>
    <h2>Email draft</h2>
    <div class="card"><p><strong>Subject:</strong> ${esc(email.subject)}</p><pre class="draft" id="draft">${esc(email.body)}</pre></div>
    <p>${email.mailto ? `<a class="btn" href="${esc(email.mailto)}">Open in my email app</a> ` : ""}<button type="button" onclick="navigator.clipboard.writeText(document.getElementById('draft').innerText).then(()=>this.textContent='Copied!')">Copy text</button></p>
    <p>When they reply, text <strong>YES</strong>${smsNumber ? ` to ${esc(smsNumber)}` : ""} and we'll set up pickup or drop-off. If they can't use it, text <strong>OTHER</strong> and we'll find it another home.</p>`,
  );
}

export function deliveriesPage({ groups, homeAddress = "" }) {
  const total = groups.reduce((s, g) => s + g.items.length, 0);
  return layout(
    "Deliveries",
    `<h1>Weekday deliveries</h1>
    <p class="lead">Items waiting at your place after a pickup, grouped by where they're going. Check them over, then drop each batch off during that place's receiving hours.</p>
    ${homeAddress && total ? `<p class="small muted">Directions start from ${esc(homeAddress)}.</p>` : ""}
    ${total ? "" : '<p class="muted">Nothing waiting at your place. Items show up here once you tap "Dropped off at home" on the driver link.</p>'}
    ${groups
      .map(
        ({ nonprofit: np, items, out }) => `<section class="card">
      <h2>${esc(np.name)} <span class="small muted">${items.length} item${items.length === 1 ? "" : "s"}${out ? " · out for delivery" : ""}</span></h2>
      <p class="small">${esc(np.address || "No address on file")}${np.phone ? ` · ${esc(np.phone)}` : ""}${np.address ? ` · <a href="https://www.google.com/maps/dir/${encodeURIComponent(homeAddress || "")}/${encodeURIComponent(np.address)}" target="_blank" rel="noopener">Directions</a>` : ""}<br>${whenOpen(np)}</p>
      <table><thead><tr><th>Item</th><th>Qty</th><th>Condition</th><th>Size</th><th>Fills</th><th>Status</th><th></th></tr></thead><tbody>
      ${items
        .map(
          (i) => `<tr><td>${esc(i.name)}</td><td>${i.quantity || 1}</td><td>${esc(i.condition || "")}</td><td>${esc(SIZE_LABEL[i.size] || "")}</td><td class="small">${esc(i.need_title)}</td>
        <td class="small">${esc(STATUS_LABEL[i.status])}</td>
        <td class="actions"><form method="post" action="/admin/items/${i.id}/declined"><input type="hidden" name="reason" value="the nonprofit couldn't use it"><button title="Release the pledge and let the donor know">Declined</button></form></td></tr>`,
        )
        .join("")}</tbody></table>
      <div class="actions">
        <a class="btn" href="/admin/deliveries/${esc(np.id)}/print" target="_blank">Printable delivery list</a>
        ${out ? "" : `<form method="post" action="/admin/deliveries/${esc(np.id)}/out"><button>Out for delivery</button></form>`}
        <form method="post" action="/admin/deliveries/${esc(np.id)}/delivered"><button title="Marks every item delivered and texts each donor a thank-you">Delivered (all)</button></form>
      </div></section>`,
      )
      .join("")}`,
  );
}

export function deliveryList({ group: { nonprofit: np, items } }) {
  return layout(
    `Delivery for ${np.name}`,
    `<p class="noprint"><a href="/admin/deliveries">← Deliveries</a> · <button onclick="print()">Print</button></p>
    <h1>${esc(BRAND)} delivery</h1>
    <p><b>${esc(np.name)}</b><br>${esc(np.address || "")}<br>Receiving hours: ${esc(np.dropoff_hours || "call ahead")}</p>
    <table><thead><tr><th>Item</th><th>Qty</th><th>Condition</th><th>Size</th><th>Fills this need</th></tr></thead><tbody>
    ${items.map((i) => `<tr><td>${esc(i.name)}</td><td>${i.quantity || 1}</td><td>${esc(i.condition || "")}</td><td>${esc(SIZE_LABEL[i.size] || "")}</td><td>${esc(i.need_title)}</td></tr>`).join("")}
    </tbody></table>
    <p>Total: ${items.reduce((s, i) => s + (i.quantity || 1), 0)} pieces</p>
    <p style="margin-top:3rem">Received by: ______________________________ &nbsp; Date: ____________</p>
    <p class="small muted">Anything you can't use, tell your driver and we'll take it back and let the donor know.</p>`,
    { nav: false },
  );
}
