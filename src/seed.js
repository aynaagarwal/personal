// Seed data for the NYC pilot: three zones and EXAMPLE nonprofits/needs.
// The organizations below are placeholders — replace them with your real
// partners (and their real needs lists) before going live.
import { Store } from "./store.js";
import { DROPOFF_SITES } from "./dropoff_sites.js";
import { todayNY, nextDow } from "./time.js";
import { ZONE_DEFAULTS, ensureRuns } from "./runs.js";

export function nextWeekday(dow, from = null) {
  // dow: 0=Sun ... 6=Sat. Returns YYYY-MM-DD of the next such day (not today), New York time.
  const base = from ? (typeof from === "string" ? from.slice(0, 10) : todayNY(from)) : todayNY();
  return nextDow(base, dow);
}

/** Per-zone settings added in the pickup-coordination update (also used to backfill older data files). */
export const ZONE_SETTINGS = {
  zone_bk: {
    signup_cutoff: { dow: 4, hour: 20 }, // Thursday 8pm, New York time
    hub: { name: "PLACEHOLDER: Park Slope hub (to be confirmed)", address: "PLACEHOLDER: hub address, Brooklyn, NY", access_notes: "PLACEHOLDER: who has the key, where to park, where to stack bags" },
  },
  zone_uws: {
    signup_cutoff: { dow: 4, hour: 20 },
    hub: { name: "PLACEHOLDER: Upper West Side hub (to be confirmed)", address: "PLACEHOLDER: hub address, New York, NY", access_notes: "PLACEHOLDER: who has the key, where to park, where to stack bags" },
  },
  zone_soho: {
    signup_cutoff: { dow: 1, hour: 20 }, // Monday 8pm for Wednesday pickups
    hub: { name: "PLACEHOLDER: SoHo hub (to be confirmed)", address: "PLACEHOLDER: hub address, New York, NY", access_notes: "PLACEHOLDER: who has the key, where to park, where to stack bags" },
  },
};

function daysFromNow(n) {
  const d = new Date();
  d.setDate(d.getDate() + n);
  return d.toISOString().slice(0, 10);
}

// --- Example nonprofits (REPLACE WITH REAL PARTNERS) --------------------
export const EXAMPLE_NONPROFITS = [
  {
    id: "np_family_shelter",
    name: "Example: Brooklyn Family Shelter",
    about: "Example: houses families with children while they find a permanent home.",
    use: "Items go straight to kids and parents living at the shelter.",
    zone_id: "zone_bk",
    address: "123 Example Ave, Brooklyn, NY 11217",
    dropoff_hours: "Mon–Fri 10am–4pm",
    email: "intake@example.org",
    phone: "(718) 555-0101",
  },
  {
    id: "np_refugee",
    name: "Example: Newcomer Family Resettlement Office",
    about: "Example: helps newly arrived refugee and immigrant families settle in Brooklyn.",
    use: "Items go into Welcome Home Kits for families moving into their first apartment here.",
    zone_id: "zone_bk",
    address: "456 Example St, Brooklyn, NY 11238",
    dropoff_hours: "Tue & Thu 11am–5pm",
    email: "donations@example.org",
    phone: "(718) 555-0142",
  },
  {
    id: "np_uws_pantry",
    name: "Example: West Side Community Pantry & Closet",
    about: "Example: a neighborhood pantry and clothing closet on the Upper West Side.",
    use: "Neighbors in need pick out what they need for free during pantry hours.",
    zone_id: "zone_uws",
    address: "789 Example Blvd, New York, NY 10025",
    dropoff_hours: "Sat 9am–1pm, Wed 3–7pm",
    email: "closet@example.org",
    phone: "(212) 555-0177",
  },
  {
    id: "np_workforce",
    name: "Example: Career Closet (interview attire)",
    about: "Example: helps job seekers with interview clothing and coaching.",
    use: "Clothes go to job seekers heading to interviews.",
    zone_id: "zone_soho",
    address: "10 Example Pl, New York, NY 10013",
    dropoff_hours: "Mon–Fri 9am–5pm",
    email: "suits@example.org",
    phone: "(212) 555-0123",
  },
  {
    id: "np_furniture",
    name: "Example: Furniture Bank (families leaving shelter)",
    about: "Example: furnishes apartments for families leaving shelter.",
    use: "Furniture goes into the new homes of families moving out of shelter.",
    zone_id: "zone_soho",
    address: "200 Example Way, New York, NY 10012",
    dropoff_hours: "By appointment",
    email: "furniture@example.org",
    phone: "(212) 555-0168",
  },
];

export function seed(store) {
  store.reset();

  // --- Zones -------------------------------------------------------------
  const zones = [
    {
      id: "zone_bk",
      name: "Park Slope + Prospect Heights",
      borough: "Brooklyn",
      zips: ["11215", "11217", "11238"],
      pickup_model: "stoop", // "Leave it on your stoop Saturday morning"
      pickup_day: 6,
      pickup_window: "Sat 9am–12pm",
      pickup_instructions: "Put items on your stoop or just inside your building door by 9am in a bag labeled GIVE.",
    },
    {
      id: "zone_uws",
      name: "Upper West Side",
      borough: "Manhattan",
      zips: ["10023", "10024", "10025", "10069"],
      pickup_model: "doorman", // "Leave it with your doorman"
      pickup_day: 6,
      pickup_window: "Sat 2pm–5pm", // afternoon, so one driver can do Park Slope in the morning
      pickup_instructions: "Leave items with your doorman/super labeled GIVE + your apartment number, or on your stoop if you're in a brownstone.",
    },
    {
      id: "zone_soho",
      name: "SoHo",
      borough: "Manhattan",
      zips: ["10012", "10013"],
      pickup_model: "business", // weekday pickups for residents + retail surplus
      pickup_day: 3,
      pickup_window: "Wed 10am–2pm",
      pickup_instructions: "Leave items with your building staff or at your shop's back door labeled GIVE. Businesses: we'll confirm a time the day before.",
    },
  ];
  zones.forEach((z) => store.insert("zones", { ...ZONE_DEFAULTS, ...ZONE_SETTINGS[z.id], ...z }));

  EXAMPLE_NONPROFITS.forEach((n) => store.insert("nonprofits", { ...n }));

  // --- Neighborhood fallback drop-off sites (real, public) -----------------
  DROPOFF_SITES.forEach((site) => store.insert("nonprofits", { ...site, fallback: true }));

  // --- Example needs (what makes this "need-led") ------------------------
  const needs = [
    { nonprofit_id: "np_family_shelter", category: "coats_winter", title: "Winter coats, kids sizes 4–14", accepts: ["coats","jackets","parkas","snowsuits","snow pants"], qty_needed: 40, min_condition: "good", deadline: daysFromNow(14), drive: "Park Slope Coat Drive" },
    { nonprofit_id: "np_family_shelter", category: "clothing_kids", title: "Kids' clothes, all sizes", accepts: ["shirts","pants","dresses","sweaters","pajamas","onesies","clothes","outfits","leggings","jeans"], qty_needed: 100, min_condition: "good", deadline: daysFromNow(45) },
    { nonprofit_id: "np_family_shelter", category: "baby_gear", title: "Strollers & baby carriers", accepts: ["strollers","carriers"], qty_needed: 10, min_condition: "good", deadline: daysFromNow(60) },
    { nonprofit_id: "np_refugee", category: "housewares", title: "Pots, pans, dishes for new apartments", accepts: ["pots","pans","dishes","plates","bowls","mugs","cups","glasses","utensils","silverware","cookware"], qty_needed: 30, min_condition: "good", deadline: daysFromNow(30), drive: "Welcome Home Kits" },
    { nonprofit_id: "np_refugee", category: "linens_bedding", title: "Sheets, towels, blankets (clean)", accepts: ["sheets","towels","blankets","comforters","duvets"], qty_needed: 50, min_condition: "good", deadline: daysFromNow(30), drive: "Welcome Home Kits" },
    { nonprofit_id: "np_refugee", category: "coats_winter", title: "Adult winter coats", accepts: ["coats","jackets","parkas"], qty_needed: 25, min_condition: "good", deadline: daysFromNow(14) },
    { nonprofit_id: "np_uws_pantry", category: "coats_winter", title: "Coats & warm layers, all sizes", accepts: ["coats","jackets","parkas","sweaters","fleeces","hats","gloves","scarves","mittens"], qty_needed: 60, min_condition: "good", deadline: daysFromNow(21), drive: "UWS Warm Winter Drive" },
    { nonprofit_id: "np_uws_pantry", category: "books", title: "Kids' books", accepts: ["books"], qty_needed: 200, min_condition: "good", deadline: daysFromNow(60) },
    { nonprofit_id: "np_uws_pantry", category: "toys_games", title: "New/like-new toys for holiday giving", accepts: ["toys","games","puzzles","dolls","legos","blocks","stuffed animals"], qty_needed: 80, min_condition: "like_new", deadline: daysFromNow(12), drive: "Holiday Toy Drive" },
    { nonprofit_id: "np_workforce", category: "professional_attire", title: "Suits, blazers, work shoes", accepts: ["suits","blazers","dress shirts","slacks","skirts","ties","dresses"], qty_needed: 75, min_condition: "like_new", deadline: daysFromNow(90) },
    { nonprofit_id: "np_workforce", category: "shoes", title: "Work shoes (clean, minimal wear)", accepts: ["shoes","boots","loafers","heels","flats"], qty_needed: 40, min_condition: "like_new", deadline: daysFromNow(90) },
    { nonprofit_id: "np_furniture", category: "furniture_small", title: "Nightstands, chairs, small tables", accepts: ["nightstands","chairs","tables","lamps","stools","shelves"], qty_needed: 20, min_condition: "good", deadline: daysFromNow(60) },
    { nonprofit_id: "np_furniture", category: "furniture_large", title: "Dressers, bed frames, sofas", accepts: ["dressers","bed frames","sofas","couches","bookcases","wardrobes"], qty_needed: 10, min_condition: "good", deadline: daysFromNow(60) },
  ];
  needs.forEach((n) => store.insert("needs", { qty_received: 0, qty_pledged: 0, active: true, ...n }, "need"));

  // --- Pickup runs for the next few pickup days (more are added as weeks pass) ---
  for (const z of store.all("zones")) ensureRuns(store, z);

  store.save();
  return store;
}

// `npm run seed` resets data/db.json
if (process.argv[1] && process.argv[1].endsWith("seed.js")) {
  const store = new Store();
  seed(store);
  console.log(`Seeded ${store.file}: ${store.all("zones").length} zones, ${store.all("nonprofits").length} nonprofits, ${store.all("needs").length} needs.`);
}
