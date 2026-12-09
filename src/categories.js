// The item taxonomy shared by the AI classifier, the matcher and the nonprofit needs lists.
// Keep it small: nonprofits post needs against these categories, so every
// category should be something a real organization would ask for.

export const CATEGORIES = {
  coats_winter: "Coats & winter gear",
  clothing_adult: "Adult clothing",
  clothing_kids: "Kids' clothing",
  professional_attire: "Professional / interview attire",
  shoes: "Shoes",
  baby_gear: "Baby gear (strollers, carriers, high chairs)",
  toys_games: "Toys & games",
  books: "Books",
  school_supplies: "School supplies & backpacks",
  housewares: "Kitchen & housewares",
  linens_bedding: "Linens, towels & bedding",
  furniture_small: "Small furniture (fits in a car)",
  furniture_large: "Large furniture (needs a van / 2 people)",
  electronics: "Working electronics & small appliances",
  hygiene_unopened: "Unopened toiletries & hygiene",
  sports_outdoor: "Sports & outdoor gear",
  pet_supplies: "Pet supplies (leashes, crates, carriers, pet beds, toys)",
  other: "Other",
};

export const CATEGORY_KEYS = Object.keys(CATEGORIES);

// Items most NYC partners will NOT take, with the reason we give the donor.
// The classifier sets `restricted` to one of these keys when it sees them.
export const RESTRICTED = {
  car_seat: "Most organizations can't accept used car seats because of crash-history and expiration rules. Many big-box stores run car-seat trade-in events — that's the best route.",
  crib: "Used cribs often don't meet current federal safety standards, so partners can't accept them. Check whether a local recycler takes them.",
  mattress: "Partners can't accept used mattresses (bed bug rules). NYC requires mattresses to be bagged for DSNY pickup.",
  opened_personal_care: "Opened toiletries and cosmetics can't be redistributed — unopened ones are very welcome though!",
  large_appliance: "We can't move large appliances in the pilot. DSNY will collect them (CFC removal appointment for fridges/ACs).",
  hazardous: "Paint, batteries, chemicals and similar items need a DSNY SAFE Disposal event.",
};

export const CONDITIONS = ["new", "like_new", "good", "worn"];
