import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";

process.env.OFFLINE_CLASSIFIER = "1"; // deterministic keyword classifier for tests

const { Store } = await import("../src/store.js");
const { seed } = await import("../src/seed.js");
const { handleInbound, markDelivered, markDeclined } = await import("../src/flow.js");
const { matchItem } = await import("../src/match.js");
const { keywordClassify } = await import("../src/classify.js");

let store;
const say = (phone, text, images = []) => handleInbound(store, { phone, text, images });

beforeEach(() => {
  store = new Store(":memory:");
  seed(store);
});

test("happy path: zip → item → condition → pickup → address → delivered thank-you", async () => {
  const p = "+19175550001";
  let r = await say(p, "hi");
  assert.match(r, /zip code/i);

  r = await say(p, "11215");
  assert.match(r, /Park Slope/);

  r = await say(p, "2 kids winter coats");
  assert.match(r, /condition/i, "asks one follow-up when condition unknown");

  r = await say(p, "good, sizes 6 and 8");
  assert.match(r, /Brooklyn Family Shelter|Resettlement/);
  assert.match(r, /first name/, "asks a first name once there's something to give");

  r = await say(p, "it's ana");
  assert.match(r, /^Thanks, Ana!/);
  assert.match(r, /1 = Volunteer stoop pickup/);

  r = await say(p, "1");
  assert.match(r, /street address/i);

  r = await say(p, "123 7th Ave Apt 4B");
  assert.match(r, /pickup/i);
  r = await say(p, "1"); // choose this week's pickup (added with the choose-a-week step)

  const items = store.filter("items", (i) => i.status === "pickup_scheduled");
  assert.equal(items.length, 1);
  assert.equal(items[0].quantity, 2);
  const need = store.get("needs", items[0].need_id);
  assert.equal(need.qty_pledged, 2);

  const note = markDelivered(store, items[0].id);
  assert.match(note.text, /arrived/);
  assert.match(note.text, /Thank you, Ana!/);
  assert.equal(store.get("needs", need.id).qty_received, 2);
  assert.equal(store.get("needs", need.id).qty_pledged, 0);
});

test("item sent before zip is remembered", async () => {
  const p = "+19175550002";
  await say(p, "box of kids books like new");
  const r = await say(p, "10024");
  assert.match(r, /West Side Community Pantry/);
});

test("out-of-area zip joins waitlist", async () => {
  const p = "+19175550003";
  await say(p, "hello");
  const r = await say(p, "11101");
  assert.match(r, /piloting/);
  assert.equal(store.find("donors", (d) => d.phone === p).waitlist, true);
});

test("restricted item gets a helpful answer, not a match", async () => {
  const p = "+19175550004";
  await say(p, "10012");
  const r = await say(p, "old car seat");
  assert.match(r, /car seat/i);
  assert.equal(store.filter("items", (i) => i.status === "info_only").length, 1);
});

test("drop-off path gives address and DONE closes the loop", async () => {
  const p = "+19175550005";
  await say(p, "10013");
  let r = await say(p, "navy suit and blazer, like new");
  assert.match(r, /Career Closet/);
  r = await say(p, "2");
  assert.match(r, /Example Pl/);
  r = await say(p, "DONE");
  assert.match(r, /thank you/i);
  assert.equal(store.filter("items", (i) => i.status === "delivered").length, 1);
});

test("worn clothing is routed to textile recycling", () => {
  const m = matchItem(store, { category: "clothing_adult", condition: "worn", quantity: 1 }, "zone_bk");
  assert.equal(m.type, "recycle");
});

test("same-zone needs win over other zones", () => {
  const m = matchItem(store, { category: "coats_winter", condition: "good", quantity: 1 }, "zone_uws");
  assert.equal(m.nonprofit.zone_id, "zone_uws");
});

test("unmatched usable item falls back to a site in the donor's neighborhood", () => {
  const m = matchItem(store, { name: "laptop", category: "electronics", condition: "good", quantity: 1 }, "zone_bk");
  assert.equal(m.type, "general");
  assert.equal(m.nonprofit.id, "site_big_reuse_gowanus");
});

test("declining releases the pledge", async () => {
  const p = "+19175550006";
  await say(p, "11238");
  await say(p, "stroller in good shape");
  await say(p, "2");
  const item = store.find("items", (i) => i.status === "dropoff_pledged");
  const before = store.get("needs", item.need_id).qty_pledged;
  markDeclined(store, item.id, "missing wheel");
  assert.equal(store.get("needs", item.need_id).qty_pledged, before - 1);
});

test("STOP opts out", async () => {
  const p = "+19175550007";
  const r = await say(p, "STOP");
  assert.match(r, /unsubscribed/);
  assert.equal(store.find("donors", (d) => d.phone === p).opted_out, true);
});

test("keyword classifier recognizes common items", () => {
  assert.equal(keywordClassify("blue winter parka").items[0].category, "coats_winter");
  assert.equal(keywordClassify("set of pots and pans").items[0].category, "housewares");
  assert.equal(keywordClassify("crib").items[0].restricted, "crib");
});

test("close match (pillow vs sheets/towels/blankets) asks the nonprofit first", async () => {
  const p = "+19175550008";
  await say(p, "10012");
  let r = await say(p, "pillow in good condition");
  assert.match(r, /Not on anyone's list/);
  assert.match(r, /555-0142/, "shares phone");
  assert.match(r, /donations@example\.org/, "shares email");
  assert.match(r, /\/ask\/itm_/, "links to the email draft");
  const item = store.find("items", (i) => i.status === "inquiry");
  assert.ok(item);

  r = await say(p, "yes");
  assert.match(r, /will take your pillow/);
  assert.match(r, /first name/);
  r = await say(p, "2"); // straight to drop-off: the name is optional
  assert.match(r, /Example St/);
  assert.equal(store.get("items", item.id).status, "dropoff_pledged");
});

test("OTHER reroutes a close match to the neighborhood fallback site", async () => {
  const p = "+19175550009";
  await say(p, "11215");
  let r = await say(p, "kitchen scale, like new");
  assert.match(r, /Not on anyone's list/);
  r = await say(p, "other");
  assert.match(r, /Housing Works Thrift Shop – Park Slope/);
  assert.equal(store.find("items", (i) => i.name === "kitchen").match_type, "general");
});

test("OTHER with no real fallback suggests Buy Nothing groups and neighbors", async () => {
  const p = "+19175550011";
  await say(p, "11215");
  await say(p, "pillow, like new");
  const r = await say(p, "other");
  assert.match(r, /couldn't find a place/);
  assert.match(r, /Buy Nothing/);
  assert.match(r, /neighbors/);
  assert.doesNotMatch(r, /donateNYC/);
});

test("doc sites are used: kids books, pet supplies, linens, office tech", async () => {
  const { fallbackFor } = await import("../src/match.js");
  const f = (name, category, zone) => fallbackFor(store, { name, category, condition: "good" }, zone)?.id;
  assert.equal(f("children's picture books", "books", "zone_bk"), "site_book_bodega_osh");
  assert.equal(f("novels", "books", "zone_bk"), "site_hw_park_slope");
  assert.equal(f("dog crate", "pet_supplies", "zone_soho"), "site_animal_haven");
  assert.equal(f("bath towels", "linens_bedding", "zone_uws"), "site_acc_manhattan");
  assert.equal(f("bath towels", "linens_bedding", "zone_bk"), "site_sean_casey");
  assert.equal(f("men's suit", "professional_attire", "zone_soho"), "site_career_gear");
  assert.equal(f("diapers", "hygiene_unopened", "zone_bk"), "site_chips");
  assert.equal(f("laptop", "electronics", "zone_soho"), "site_mfta");
  assert.equal(f("toaster", "electronics", "zone_soho"), undefined, "MFTA takes office tech only");
});

test("no real fallback gives the Buy Nothing message", () => {
  const m = matchItem(store, { name: "toaster", category: "electronics", condition: "good", quantity: 1 }, "zone_soho");
  assert.equal(m.type, "recycle");
  assert.match(m.message, /couldn't find a place that would work/);
});

test("fallbacks are chosen per neighborhood and item type", async () => {
  const { fallbackFor } = await import("../src/match.js");
  const f = (category, zone, condition = "good") => fallbackFor(store, { category, condition }, zone)?.id;
  assert.equal(f("books", "zone_soho"), "site_hw_bookstore");
  assert.equal(f("clothing_adult", "zone_soho"), "site_hw_soho");
  assert.equal(f("furniture_large", "zone_soho"), undefined, "SoHo Housing Works takes no furniture");
  assert.equal(f("electronics", "zone_bk"), "site_big_reuse_gowanus");
  assert.equal(f("baby_gear", "zone_bk"), "site_little_essentials");
  assert.equal(f("housewares", "zone_uws"), "site_hw_columbus_74");
  assert.equal(f("clothing_adult", "zone_uws", "worn"), "site_wearable_columbus");
  assert.equal(f("clothing_adult", "zone_bk", "worn"), "site_wearable_gap");
});

test("exact match still goes straight through", () => {
  const m = matchItem(store, { name: "towels", category: "linens_bedding", condition: "good", quantity: 3 }, "zone_bk");
  assert.equal(m.type, "need");
});

test("coordinator can resolve an inquiry from the dashboard", async () => {
  const { adminResolveInquiry } = await import("../src/flow.js");
  const p = "+19175550010";
  await say(p, "10024");
  await say(p, "pillow good");
  const item = store.find("items", (i) => i.status === "inquiry");
  const note = adminResolveInquiry(store, item.id, true);
  assert.match(note.text, /will take/);
  assert.equal(store.get("items", item.id).status, "matched");
});

test("inquiry email draft mentions the item and the need", async () => {
  const { inquiryEmail } = await import("../src/match.js");
  const need = store.find("needs", (n) => n.title.startsWith("Sheets"));
  const np = store.get("nonprofits", need.nonprofit_id);
  const e = inquiryEmail({ item: { name: "pillow", quantity: 2, condition: "like_new" }, need, nonprofit: np, zoneName: "SoHo" });
  assert.match(e.subject, /2 pillow/);
  assert.match(e.body, /sheets, towels, blankets/);
  assert.match(e.mailto, /^mailto:donations@example\.org\?subject=/);
});

test("a sure local drop-off beats asking a nonprofit in another neighborhood", () => {
  const m = matchItem(store, { name: "novels", category: "books", condition: "good", quantity: 5 }, "zone_soho");
  assert.equal(m.type, "general");
  assert.equal(m.nonprofit.id, "site_hw_bookstore");
});

test("animal shelters never get pillows or comforters", async () => {
  const { fallbackFor } = await import("../src/match.js");
  for (const zone of ["zone_bk", "zone_uws", "zone_soho"]) {
    assert.equal(fallbackFor(store, { name: "pillow", category: "linens_bedding", condition: "good" }, zone), null);
    assert.equal(fallbackFor(store, { name: "down comforter", category: "linens_bedding", condition: "good" }, zone), null);
  }
});

test("match texts explain the organization and give the drop-off address", async () => {
  await say("sim:about", "11215");
  const reply = await say("sim:about", "kids picture books, good condition");
  assert.match(reply, /Brooklyn Book Bodega/);
  assert.match(reply, /About: .*free books to kids/);
  assert.match(reply, /How it's used: /);
  assert.match(reply, /📍 .*336 3rd St/);
});

test("a local site beats a listed need in another neighborhood", () => {
  // Kids' books are on the UWS pantry's list, but a Park Slope donor has Book Bodega nearby.
  const m = matchItem(store, { name: "books", donor_note: "kids books", category: "books", condition: "good", quantity: 5 }, "zone_bk");
  assert.equal(m.nonprofit.id, "site_book_bodega_osh");
  const uws = matchItem(store, { name: "books", donor_note: "kids books", category: "books", condition: "good", quantity: 5 }, "zone_uws");
  assert.equal(uws.type, "need");
});
