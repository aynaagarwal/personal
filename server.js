import path from "node:path";
import { pathToFileURL } from "node:url";
import express from "express";
import multer from "multer";
import { Store, normalizeZip, zoneForZip } from "./src/store.js";
import { seed, EXAMPLE_NONPROFITS, ZONE_SETTINGS } from "./src/seed.js";
import { ZONE_DEFAULTS, newRun, unitsFor } from "./src/runs.js";
import { now } from "./src/time.js";
import { parseName } from "./src/names.js";
import { DROPOFF_SITES } from "./src/dropoff_sites.js";
import { handleInbound, availabilityRequests, markDelivered, markDeclined, nextRun, adminResolveInquiry, tooBigForPickup, pickupReminders, markNotFound, markCantTake, CANT_TAKE_REASONS, publicUrl } from "./src/flow.js";
import { classify, aiEnabled, guessSize } from "./src/classify.js";
import { matchItem, driveProgress, inquiryEmail } from "./src/match.js";
import { CATEGORIES } from "./src/categories.js";
import { sendSms, fetchTwilioMedia, validTwilioRequest, twiml, twilioEnabled } from "./src/sms.js";
import * as views from "./src/views.js";
import * as driver from "./src/driver.js";
import { askDriversToConfirm, textBackups } from "./src/volunteers.js";
import { sweep, expectedDropoffs } from "./src/sweep.js";
import { hubDeliveries, deliveryGroup, markOutForDelivery, markAllDelivered } from "./src/deliveries.js";
import { todayNY } from "./src/time.js";

export function createApp(store = new Store()) {
  if (!store.all("zones").length) seed(store);
  // Older data files stored the nonprofit email as `contact`.
  for (const np of store.all("nonprofits")) if (!np.email && np.contact?.includes("@")) np.email = np.contact;
  // Older data files predate the mission ("about") and "how it's used" text.
  const known = Object.fromEntries([...DROPOFF_SITES, ...EXAMPLE_NONPROFITS].map((n) => [n.id, n]));
  for (const np of store.all("nonprofits")) {
    if (np.about === undefined && known[np.id]) Object.assign(np, { about: known[np.id].about, use: known[np.id].use });
  }
  // Older data files predate the pickup-coordination settings.
  for (const z of store.all("zones")) {
    for (const [k, v] of Object.entries({ ...ZONE_DEFAULTS, ...ZONE_SETTINGS[z.id] })) if (z[k] === undefined) z[k] = v;
  }
  for (const r of store.all("runs")) {
    const zone = store.get("zones", r.zone_id);
    for (const [k, v] of Object.entries(newRun(zone, r.date))) if (r[k] === undefined) r[k] = v;
  }
  store.save();

  const app = express();
  const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 8 * 1024 * 1024 } });
  const smsNumber = process.env.TWILIO_FROM_NUMBER || "";
  app.set("trust proxy", true);
  app.use(express.urlencoded({ extended: true }));
  app.use(express.json({ limit: "12mb" }));
  app.use(express.static("public"));

  const upcomingRuns = () =>
    [...store.filter("runs", (r) => r.status === "scheduled" && r.date >= todayNY())].sort((a, b) => a.date.localeCompare(b.date));

  // ---------------- Public pages ----------------
  app.get("/", (req, res) => res.send(views.home({ zones: store.all("zones"), drives: driveProgress(store), runs: upcomingRuns(), smsNumber })));

  app.get("/give", (req, res) => res.send(views.giveForm({ zones: store.all("zones") })));

  app.post("/give", upload.single("photo"), async (req, res) => {
    const { description = "", condition = "", zip: zipRaw, phone: phoneRaw, delivery = "pickup", address = "" } = req.body;
    const zip = normalizeZip(zipRaw);
    const phone = normalizePhone(phoneRaw);
    const zone = zoneForZip(store, zip);
    if (!zip || !phone) return res.status(400).send(views.giveForm({ zones: store.all("zones"), error: "Please enter a 5-digit zip code and a mobile number." }));
    let donor = store.find("donors", (d) => d.phone === phone) || store.insert("donors", { phone, opted_out: false, donations: 0 }, "dnr");
    const firstName = parseName(req.body.first_name);
    store.update("donors", donor.id, { zip, zone_id: zone?.id || null, address: address || donor.address || null, waitlist: !zone, ...(firstName ? { name: firstName } : {}) });
    if (!zone) return res.send(views.layout("Thanks", `<h1>Thanks!</h1><p>We're not in ${views.esc(zip)} yet — we'll text you when we launch nearby.</p>`));
    if (delivery === "pickup" && !(address || donor.address)) {
      return res.status(400).send(views.giveForm({ zones: store.all("zones"), error: "Add your street address so a volunteer can pick it up (or choose drop-off)." }));
    }

    const images = req.file && /^image\/(jpeg|png|gif|webp)$/.test(req.file.mimetype) ? [{ mediaType: req.file.mimetype, data: req.file.buffer.toString("base64") }] : [];
    if (!images.length && !description.trim()) return res.status(400).send(views.giveForm({ zones: store.all("zones"), error: "Add a photo or a short description." }));
    const result = await classify({ text: `${description}${condition ? ` (condition: ${condition})` : ""}`, images });

    const items = result.items.slice(0, 3).map((it) => ({ ...it, condition: condition || it.condition || "good", size: it.restricted ? null : it.size || guessSize(it.category, `${it.name} ${description}`) || "small_furniture" }));
    const pickupUnits = items.filter((i) => !i.restricted && !tooBigForPickup(zone, i)).reduce((s, i) => s + unitsFor(i), 0);
    // The web form has no week picker: it books the first run that's still open and has room.
    const run = delivery === "pickup" ? nextRun(store, zone, { units: pickupUnits, donorId: donor.id }) : null;
    const lines = [];
    const dropoffs = new Map();
    const asks = [];
    const orgs = new Map();
    if (delivery === "pickup" && !run) lines.push("Our next pickups are full, so we've listed where to drop things off instead.");
    for (const item of items) {
      const m = matchItem(store, { ...item, donor_note: description }, zone.id);
      const ok = m.type === "need" || m.type === "general";
      const ask = m.type === "ask";
      const big = tooBigForPickup(zone, item);
      const onRun = ok && run && !big;
      const row = store.insert("items", {
        donor_id: donor.id, zone_id: zone.id, name: item.name, category: item.category, category_label: CATEGORIES[item.category],
        quantity: item.quantity, condition: item.condition, sizes: item.sizes, size: item.size, restricted: item.restricted, donor_note: description || null,
        classified_by: result.source, match_type: m.type, need_id: m.need?.id || null, nonprofit_id: m.nonprofit?.id || null,
        status: onRun ? "pickup_scheduled" : ok ? "dropoff_pledged" : ask ? "inquiry" : "info_only", run_id: onRun ? run.id : null,
        handoff: onRun && zone.pickup_model === "business" ? true : undefined,
        pledged_at: ok && !onRun ? now().toISOString() : undefined,
      }, "itm");
      if (ok && m.need) store.update("needs", m.need.id, { qty_pledged: m.need.qty_pledged + (row.quantity || 1) });
      if (ok && !onRun) dropoffs.set(m.nonprofit.id, m.nonprofit);
      if (m.nonprofit && m.type !== "restricted") orgs.set(m.nonprofit.id, m.nonprofit);
      lines.push(`${item.quantity > 1 ? `${item.quantity} × ` : ""}${item.name}: ${m.message}${ok && big && delivery === "pickup" ? " It's too big for our volunteer cars right now, so it needs a drop-off." : ""}`);
      if (ask) asks.push(row);
    }
    const anyOk = store.filter("items", (i) => i.donor_id === donor.id && i.run_id === run?.id).length > 0;
    res.send(views.giveResult({ lines, delivery, run: anyOk ? run : null, zone, dropoffs: [...dropoffs.values()], asks, orgs: [...orgs.values()] }));
  });

  // Email-draft page linked from the "ask them first" text (item ids are unguessable).
  app.get("/ask/:id", (req, res) => {
    const item = store.get("items", req.params.id);
    if (!item || !item.need_id) return res.status(404).send(views.layout("Not found", "<h1>Link expired</h1>"));
    const need = store.get("needs", item.need_id);
    const nonprofit = store.get("nonprofits", item.nonprofit_id);
    const zone = store.get("zones", item.zone_id);
    const email = inquiryEmail({ item, need, nonprofit, zoneName: zone?.name });
    res.send(views.askPage({ item, nonprofit, email, smsNumber }));
  });

  app.get("/volunteer", (req, res) => res.send(views.volunteerPage({ zones: store.all("zones"), runs: upcomingRuns(), done: req.query.done })));

  app.post("/volunteer", (req, res) => {
    const { name, phone: phoneRaw, vehicle } = req.body;
    const phone = normalizePhone(phoneRaw);
    if (!name || !phone) return res.redirect("/volunteer");
    const vol = store.find("volunteers", (v) => v.phone === phone) || store.insert("volunteers", { name, phone, vehicle }, "vol");
    // "On call as a backup" puts the chosen runs in backup_ids instead of the driver list.
    const backup = Boolean(req.body.backup);
    if (backup) store.update("volunteers", vol.id, { backup: true });
    const runIds = [].concat(req.body.run_ids || []);
    for (const id of runIds) {
      const run = store.get("runs", id);
      if (!run) continue;
      const key = backup ? "backup_ids" : "volunteer_ids";
      const list = run[key] || [];
      if (!list.includes(vol.id)) store.update("runs", id, { [key]: [...list, vol.id] });
    }
    res.redirect("/volunteer?done=1");
  });

  // ---------------- SMS: Twilio webhook ----------------
  // Point your Twilio number's "A message comes in" webhook at POST {PUBLIC_URL}/sms
  app.post("/sms", async (req, res) => {
    if (!validTwilioRequest(req)) return res.status(403).send("invalid signature");
    // Twilio gives up after ~15s, and a photo + Claude conversation can take longer.
    // Acknowledge right away, then send the reply as its own text.
    res.type("text/xml").send(twiml(null));
    try {
      const images = await fetchTwilioMedia(req.body).catch(() => []);
      const reply = await handleInbound(store, { phone: req.body.From, text: req.body.Body || "", images });
      await sendSms(store, req.body.From, reply, { kind: "reply", log: false });
    } catch (err) {
      console.error("[sms] failed to handle inbound text:", err.message);
    }
  });

  // ---------------- SMS simulator ----------------
  app.get("/simulator", (req, res) => res.send(views.simulatorPage({ smsNumber })));
  app.post("/api/sim/send", async (req, res) => {
    const { phone, text = "", image } = req.body;
    if (!String(phone || "").startsWith("sim:")) return res.status(400).json({ error: "simulator phone must start with sim:" });
    const images = [];
    const m = typeof image === "string" && image.match(/^data:(image\/(?:jpeg|png|gif|webp));base64,(.+)$/);
    if (m) images.push({ mediaType: m[1], data: m[2] });
    await handleInbound(store, { phone, text, images });
    res.json({ log: store.find("conversations", (c) => c.phone === phone)?.log || [] });
  });
  app.get("/api/sim/log", (req, res) => res.json({ log: store.find("conversations", (c) => c.phone === req.query.phone)?.log || [] }));

  // ---------------- Driver link (no admin password; one run; expires after the run date) ----------------
  const openRun = (req, res) => {
    const link = driver.openDriverLink(store, req.params.runId, req.params.token);
    if (link.status) {
      res.status(link.status).send(views.layout("Driver link", `<h1>${link.status === 410 ? "This driver link has expired" : "Driver link not found"}</h1><p>Ask your coordinator for this week's link.</p>`, { nav: false }));
      return null;
    }
    return link;
  };
  app.get("/driver/:runId/:token", (req, res) => {
    const link = openRun(req, res);
    if (!link) return;
    const stops = driver.driverStops(store, link.run);
    res.send(views.driverPage({ run: link.run, zone: link.zone, stops, mapsUrl: driver.routeUrl(store, link.run, link.zone, stops), base: driver.driverPath(link.run), reasons: CANT_TAKE_REASONS }));
  });
  app.post("/driver/:runId/:token/stops/:donorId/:action", async (req, res) => {
    const link = openRun(req, res);
    if (!link) return;
    const { run } = link;
    const { donorId, action } = req.params;
    if (!store.filter("items", (i) => i.run_id === run.id && i.donor_id === donorId).length) return res.status(404).send("not on this run");
    const note = {
      picked_up: () => driver.pickedUp(store, run, donorId),
      not_found: () => markNotFound(store, run.id, donorId),
      cant_take: () => markCantTake(store, run.id, donorId, req.body.reason),
      on_my_way: () => driver.onMyWay(store, run, donorId),
    }[action]?.();
    if (note) await sendSms(store, note.phone, note.text, { kind: `driver_${action}` });
    res.redirect(`${driver.driverPath(run)}#stop-${donorId}`);
  });
  app.post("/driver/:runId/:token/unloaded", (req, res) => {
    const link = openRun(req, res);
    if (!link) return;
    if (link.zone.delivery_model === "hub") driver.unloadedAtHub(store, link.run);
    res.redirect(`${driver.driverPath(link.run)}?unloaded=1`);
  });

  // ---------------- Coordinator (admin) ----------------
  const admin = express.Router();
  admin.use(basicAuth);
  admin.get("/", async (req, res) => {
    await app.locals.sweep();
    res.send(views.adminPage({ store, drives: driveProgress(store), aiOn: aiEnabled(), twilioOn: twilioEnabled(), expected: expectedDropoffs(store), requests: availabilityRequests(store) }));
  });
  admin.get("/runs/:id", (req, res) => {
    const run = store.get("runs", req.params.id);
    if (!run) return res.status(404).send("not found");
    res.send(views.routeSheet({ store, run, driverUrl: `${publicUrl()}${driver.driverPath(run)}` }));
  });
  admin.post("/runs/:id/remind", async (req, res) => {
    if (!store.get("runs", req.params.id)) return res.status(404).send("not found");
    for (const m of pickupReminders(store, req.params.id)) await sendSms(store, m.phone, m.text, { kind: "reminder" });
    res.redirect("/admin");
  });
  admin.post("/runs/:id/confirm", async (req, res) => {
    for (const m of askDriversToConfirm(store, req.params.id)) await sendSms(store, m.phone, m.text, { kind: "volunteer" });
    res.redirect("/admin");
  });
  admin.post("/runs/:id/backups", async (req, res) => {
    for (const m of textBackups(store, req.params.id)) await sendSms(store, m.phone, m.text, { kind: "volunteer" });
    res.redirect("/admin");
  });
  admin.post("/donors/:id/availability-handled", (req, res) => {
    const at = new Date().toISOString();
    for (const i of store.filter("items", (x) => x.donor_id === req.params.id && x.availability_request && !x.availability_handled_at)) {
      store.update("items", i.id, { availability_handled_at: at });
    }
    res.redirect("/admin");
  });
  admin.post("/announce", async (req, res) => {
    const { zone_id, text } = req.body;
    for (const d of store.filter("donors", (x) => x.zone_id === zone_id && !x.opted_out)) await sendSms(store, d.phone, text, { kind: "announcement" });
    res.redirect("/admin");
  });
  admin.post("/items/:id/picked_up", (req, res) => {
    store.update("items", req.params.id, { status: "picked_up", picked_up_at: new Date().toISOString() });
    res.redirect(req.get("Referer") || "/admin");
  });
  admin.post("/items/:id/delivered", async (req, res) => {
    const note = markDelivered(store, req.params.id);
    if (note) await sendSms(store, note.phone, note.text, { kind: "thank_you" });
    res.redirect(req.get("Referer") || "/admin");
  });
  admin.post("/items/:id/declined", async (req, res) => {
    const note = markDeclined(store, req.params.id, req.body.reason || "");
    if (note) await sendSms(store, note.phone, note.text, { kind: "declined" });
    res.redirect(req.get("Referer") || "/admin");
  });
  admin.post("/items/:id/inquiry/:answer", async (req, res) => {
    const note = adminResolveInquiry(store, req.params.id, req.params.answer === "yes");
    if (note) await sendSms(store, note.phone, note.text, { kind: "inquiry_result" });
    res.redirect(req.get("Referer") || "/admin");
  });
  admin.post("/needs", (req, res) => {
    const { nonprofit_id, title, category, qty_needed, min_condition, deadline, drive, accepts = "" } = req.body;
    store.insert("needs", { nonprofit_id, title, category, accepts: accepts.split(",").map((x) => x.trim()).filter(Boolean), qty_needed: Number(qty_needed) || 1, min_condition, deadline: deadline || null, drive: drive || null, qty_received: 0, qty_pledged: 0, active: true }, "need");
    res.redirect("/admin");
  });
  admin.post("/needs/:id/toggle", (req, res) => {
    const n = store.get("needs", req.params.id);
    store.update("needs", n.id, { active: !n.active });
    res.redirect("/admin");
  });
  admin.get("/deliveries", (req, res) => res.send(views.deliveriesPage({ groups: hubDeliveries(store) })));
  admin.get("/deliveries/:npId/print", (req, res) => {
    const group = deliveryGroup(store, req.params.npId);
    if (!group) return res.redirect("/admin/deliveries");
    res.send(views.deliveryList({ group }));
  });
  admin.post("/deliveries/:npId/out", (req, res) => {
    markOutForDelivery(store, req.params.npId);
    res.redirect("/admin/deliveries");
  });
  admin.post("/deliveries/:npId/delivered", async (req, res) => {
    for (const note of markAllDelivered(store, req.params.npId)) await sendSms(store, note.phone, note.text, { kind: "thank_you" });
    res.redirect("/admin/deliveries");
  });
  admin.get("/export.csv", (req, res) => {
    const cols = ["created_at", "zone_id", "name", "category", "quantity", "condition", "sizes", "size", "restricted", "match_type", "nonprofit_id", "status", "run_id", "handoff", "pledged_at", "picked_up_at", "at_hub_at", "out_for_delivery_at", "delivered_at", "decline_reason", "classified_by"];
    const rows = store.all("items").map((i) => cols.map((c) => `"${String(i[c] ?? "").replace(/"/g, '""')}"`).join(","));
    res.type("text/csv").attachment("items.csv").send([cols.join(","), ...rows].join("\n"));
  });
  app.use("/admin", admin);

  // Quiet drop-off pledges: reminder at 2 days, release at 7. Runs hourly and on each admin page load.
  app.locals.sweep = async () => {
    for (const m of sweep(store, now())) await sendSms(store, m.phone, m.text, { kind: m.kind });
  };
  app.locals.store = store;
  return app;
}

function basicAuth(req, res, next) {
  const pw = process.env.ADMIN_PASSWORD;
  if (!pw) return next();
  const [, b64] = (req.get("Authorization") || "").split(" ");
  const [, pass] = Buffer.from(b64 || "", "base64").toString().split(":");
  if (pass === pw) return next();
  res.set("WWW-Authenticate", 'Basic realm="coordinator"').status(401).send("Coordinator login required");
}

export function normalizePhone(raw) {
  const digits = String(raw || "").replace(/\D/g, "");
  if (digits.length === 10) return `+1${digits}`;
  if (digits.length === 11 && digits.startsWith("1")) return `+${digits}`;
  return digits.length >= 10 ? `+${digits}` : null;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const port = Number(process.env.PORT || 3000);
  const app = createApp();
  setInterval(() => app.locals.sweep().catch((err) => console.error("[sweep]", err.message)), 60 * 60 * 1000).unref();
  app.listen(port, () => {
    console.log(`Giving Loop running on http://localhost:${port}`);
    console.log(`  Claude photo recognition: ${aiEnabled() ? "on" : "off (keyword fallback)"}`);
    console.log(`  Conversation: ${aiEnabled() && process.env.CONVERSATION_MODE !== "scripted" ? "Claude (adapts to what donors type)" : "scripted"}`);
    console.log(`  Twilio: ${twilioEnabled() ? "live" : "not configured — texts are simulated"}`);
  });
}
