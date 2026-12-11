# Giving Loop: neighborhood donation matching (NYC pilot prototype)

Donors **text a photo** of something they'd otherwise throw out. The app works out what the item is, **matches it to a local nonprofit that has asked for it**, and lets the donor choose a **pickup on the neighborhood's pickup day** or **drop-off**. When the item arrives, the donor gets a thank-you text that says where it went.

Pilot zones: **Park Slope + Prospect Heights** (stoop pickups, Saturday), **Upper West Side** (doorman pickups, Saturday), and **SoHo** (residents and businesses, Wednesday).

> "Giving Loop" is a placeholder name. Set `BRAND_NAME` to rename it. All nonprofits in the seed data are **examples**. Replace them with your real partners and their needs lists before launch.

## What's in the prototype

| Page | Who it's for | What it does |
|---|---|---|
| `POST /sms` | Donors (real texts) | Twilio webhook that runs the text conversation |
| `/simulator` | You | A phone-style UI for testing the text flow without Twilio |
| `/give` | Donors | Web form alternative to texting (photo, description, zip, pickup or drop-off) |
| `/admin` | Coordinator | Stats, drive progress, pickup runs, incoming items, nonprofit needs, zone-wide texts, CSV export |
| `/admin/runs/:id` | Coordinator | Printable route sheet with a Google Maps route link and a **Copy driver link** button |
| `/driver/:runId/:token` | You, on pickup day | One run's stops in route order with per-stop buttons; no login, expires after 11:59pm NY on the run date |
| `/admin/deliveries` | Coordinator | Items waiting at your place, grouped by nonprofit, with next open times and directions: Out for delivery, Delivered (all), printable delivery list with a signature line |

### The text conversation

```
Donor: [photo of coats]
Bot:   Hi! 👋 ... What's your zip code?
Donor: 11215
Bot:   Thanks! Looks like: 3 kids winter coats. What sizes are they?
Donor: 5 and 7, like new
Bot:   • 3 × kids winter coats: ✅ Brooklyn Family Shelter needs this: "Winter coats, kids sizes 4–14"
       What's your first name? We'll share it with your driver and the nonprofit so they know who to thank.
Donor: Ana
Bot:   Thanks, Ana!
       How should it get there?
       1 = Stoop pickup. We pick up once a week for now: Saturday mornings (9am–12pm), this week or next.
       2 = Drop it off yourself, whenever suits you during their hours (Mon–Fri 10am–4pm).
       3 = Neither of these works for me
       Plans change? Text PICKUP or DROPOFF anytime to switch.
Donor: 1
Bot:   What's your street address (and apt #)?
Donor: 412 5th Ave Apt 2
Bot:   Which pickup works?
       1 = Sat, Dec 12
       2 = Sat, Dec 19
       (9am–12pm)
Donor: 2
Bot:   You're on the Sat, Dec 19 pickup... bag it, label it GIVE, put it on your stoop by 9am.
       Need to hand it over in person? Reply HANDOFF and your driver will text when they're close.
 ...Friday night...
Bot:   Reminder: your Park Slope + Prospect Heights pickup is tomorrow, 9am–12pm. ...
       Reply SKIP if it won't be ready and we'll move you to next week.
 ...Saturday: picked up; the shelter is closed weekends, so it waits at your place and goes over Tuesday...
Bot:   Your kids winter coats just arrived at Brooklyn Family Shelter. 💛 The Park Slope Coat Drive is now at 23/40!
```

How the flow is designed:
- **A photo and a zip code are enough to start.** Anything sent before the zip is remembered, so donors never have to resend it.
- **A first name, once, and only after a match.** When a donor first has something a partner can take, we ask their first name (for the driver's stop list and thank-you texts). It's optional: SKIP, "rather not", or answering 1/2 moves on, and we never ask again. The web form has an optional first-name field.
- **The bot asks at most one follow-up question about the item**, and only when the answer changes where the item can go (condition, kids' size, whether it works).
- **Exact matches go straight through; close matches are checked first.** If an item is in the right category but isn't on the nonprofit's list (a pillow, when they asked for sheets, towels and blankets), the donor gets the nonprofit's phone, email and a link to a pre-written email (`/ask/:id`). The donor replies YES once the nonprofit agrees, or OTHER to send the item to the general reuse partner. A coordinator can do the same from the dashboard with "They said yes" / "They said no". Each need has an `accepts` list of item words that defines an exact match.
- **Items are matched to needs first.** Open needs in the same zone come first, then drives, then urgent and least-filled needs. When no nonprofit asked for an item, it goes to a **fallback drop-off site in the donor's own neighborhood** that takes that kind of item (`src/dropoff_sites.js`, drawn from the "NYC Donation Collection List" doc: Housing Works, Big Reuse, Little Essentials, Brooklyn Book Bodega, CHiPS, St. Mary's, Sean Casey, Cathedral Community Cares, ACC Manhattan, the Bowery Mission, Career Gear, Animal Haven, the Family Justice Centers, plus citywide New York Cares Coat Drive and Materials for the Arts). Sites can prefer, require or exclude item words (kids' books, office tech only, no pillows). Worn textiles go to the neighborhood's Greenmarket textile collection. If nothing real fits, the donor is told we couldn't find a place and is encouraged to try a local Buy Nothing group or ask neighbors before disposing of it.
- **Items partners won't take get a useful answer**: car seats, cribs, mattresses, large appliances and hazardous waste each get a specific reason and a better place to take them.
- **Zip codes outside the pilot** go on a waitlist, which shows you where to expand next.
- **Pickup or drop-off, and either can change.** The choice says plainly that pickups happen once a week for now (Saturday mornings in Park Slope + Prospect Heights, Saturday afternoons on the Upper West Side, Wednesdays in SoHo) and that drop-off works any time during the place's hours. Asking for another day ("can you come Sunday?") gets that explanation and an offer of drop-off; "not sure" gets both options explained. **3 = Neither works** is offered on both the pickup/drop-off choice and the pick-a-week question: we ask what would work better (a weekday evening, a Sunday, help carrying it down), save their answer on the items, and list it on the dashboard under **Needs another option** for the coordinator to follow up. The match stays open and 1 or 2 still work. After booking, `DROPOFF` moves a scheduled pickup to drop-off and `PICKUP` moves a drop-off pledge onto a pickup (large items stay drop-offs), without double-counting the pledge.
- **Donors choose the week.** After pickup (and an address), the donor picks one of the next two runs that are still open and have room. If only one is open, it's booked without asking. A run closes at the zone's signup cutoff (Thursday 8pm for Saturday zones, Monday 8pm for SoHo, New York time).
- **Runs fill by size, not just stops.** Each item gets a size (`bag`, `box`, `small_furniture`, `large`); bags and boxes count 1 unit, small furniture 4. A run holds `capacity_units` (30) and 15 stops. Size is folded into the one follow-up question when it matters. Large items get drop-off only while the zone's `pickup_allows_large` is false.
- **Missed pickups and hand-offs.** If the driver marks a stop **Not found**, the donor can reply 1 to move to next week or 2 to drop it off. **Can't take** (wet, stained, broken, not as described) releases the pledge with a kind text. Hand-off stops (HANDOFF, or any SoHo business) get an "about 10 minutes away" text when the driver taps **On my way**.
- **Quiet drop-offs.** A drop-off pledge with no DONE gets one reminder (address and hours) after 2 days; after 7 days it's released (`pledge_expired`) with one "no worries" text. This runs hourly and on each dashboard load.
- Keywords: `NEW` starts over, `DONE` confirms a drop-off, `SKIP` moves a pickup to next week, `PICKUP` / `DROPOFF` switch how it gets there, `HANDOFF` asks the driver to text before arriving, `YES` / `OTHER` answer a close match, `HELP`, `STOP`.

### Item statuses

| Status | Meaning |
|---|---|
| `matched` | Matched, no pickup or drop-off chosen yet |
| `inquiry` | Close match, waiting for the nonprofit to say yes |
| `pickup_scheduled` | On a pickup run |
| `dropoff_pledged` | Donor will drop it off |
| `not_found` | Driver didn't see it; waiting on the donor's 1 or 2 |
| `picked_up` | In the driver's car |
| `at_hub` | Waiting at your place for a weekday delivery (shown as "At your place") |
| `out_for_delivery` | On its way from your place to the nonprofit |
| `delivered` | Arrived; the donor got a thank-you |
| `declined` | The driver or nonprofit couldn't take it; pledge released |
| `pledge_expired` | Drop-off pledge went quiet for 7 days; pledge released |
| `info_only` | Not accepted; the donor got a better place to take it |

Places open on pickup day go `picked_up → delivered` the same afternoon. Everything else goes `picked_up → at_hub → out_for_delivery → delivered`.

### Zone settings (`src/seed.js`)

| Setting | Default | Meaning |
|---|---|---|
| `pickup_day`, `pickup_window` | Park Slope Sat 9am–12pm, UWS Sat 2pm–5pm, SoHo Wed 10am–2pm | One fixed window per zone, set so one driver can cover all three |
| `signup_cutoff` | `{dow: 4, hour: 20}` (Thu 8pm); SoHo `{dow: 1, hour: 20}` | Last moment to join that week's run, New York time |
| `capacity_units` | 30 | Units a run can carry (bag/box 1, small furniture 4) |
| `pickup_allows_large` | false | Whether large furniture can go on a pickup |

### Same-day or from home

Each nonprofit and drop-off site has `receiving_hours` (days and times) read from its free-text hours (`src/hours.js`). Where the text says "by appointment" or "call first", it's flagged `needs_appointment`; where listings disagree or say "confirm", it's flagged `hours_unclear`. The dashboard lists flagged places.

On pickup day, a place goes on the route if its hours are clear, no appointment is needed, and it's open for at least 30 minutes after you could get there (the end of the window plus half an hour). Everything else goes home: set your **home base** address once on the dashboard. It's used only for the driver route and the deliveries page, never shown to donors.

### Driver link

Each run has a random token. Copy the link from the route sheet and open it on your phone. It shows only that run: stops in route order with first name ("Neighbor" if the donor skipped it), address, apt, items, size and a hand-off flag, plus a Google Maps route through the stops, then any places open that day (with a **Delivered here** button that sends thank-yous), then home (with **Dropped off at home**). It shows no phone numbers, and it stops working after 11:59pm New York time on the run date.

## Run it

```bash
npm install
```

```bash
npm start
```

Open http://localhost:3000/simulator and text `11215`, then "bag of kids winter coats".

```bash
npm test
```

Data is stored in `data/db.json` and is created and seeded on first run. To reset it:

```bash
npm run seed
```

### Turn on photo recognition (Claude)

Without credentials, the app uses a simple keyword matcher on the text and ignores photos. To have Claude read photos, you need a Claude Console account (console.anthropic.com, separate from claude.ai) with credits. Then either:

- **Sign in from your laptop (easiest):** install Anthropic's CLI and sign in once. The app detects the sign-in automatically.

  ```bash
  brew install anthropics/tap/ant
  ```

  ```bash
  ant auth login
  ```

- **Or use an API key** (required on a server): create one at https://platform.claude.com/settings/keys and set it in the terminal before `npm start`:

  ```bash
  export ANTHROPIC_API_KEY=sk-ant-...
  ```

When the server starts, it prints `Claude photo recognition: on` if it found credentials.

### Conversational replies

With Claude on, donors can text however they like ("11215 here, got 2 coats my kid outgrew, can someone grab them sat?"). Claude reads each message and drives the same scripted engine through tools (`src/converse.js`), so the matching, drop-off sites and schedules stay exactly as curated:

- Facts (addresses, hours, phone numbers, emails, links, dates) come only from the engine. If Claude's wording drops one, the scripted text is sent instead.
- STOP, START, HELP and NEW always get the scripted response.
- If a Claude call fails, the scripted engine answers, so donors always get a reply.
- To turn it off and use only the script, set `CONVERSATION_MODE=scripted`.

To see real Claude replies to a dozen messy donor texts (uses your credits, roughly $0.50–1.50 per run):

```bash
npm run eval:chat
```

The app calls `claude-opus-5-5` with structured outputs (`src/classify.js`). If a call fails, it falls back to the keyword matcher, so donors always get an answer.

### Connect a real phone number (Twilio)

1. Buy an SMS/MMS-capable number in Twilio. US numbers need A2P 10DLC registration before sending at volume; start this early, because approval can take a couple of weeks.
2. Deploy the app somewhere public (Render, Railway, Fly.io) or use a tunnel such as `ngrok http 3000` for testing.
3. Set the environment variables:

```bash
export TWILIO_ACCOUNT_SID=AC...
export TWILIO_AUTH_TOKEN=...
export TWILIO_FROM_NUMBER=+1917...
export PUBLIC_URL=https://your-app.example.com
export ADMIN_PASSWORD=choose-one
```

4. In Twilio, under Phone Number → Messaging → "A message comes in", set the webhook to `POST https://your-app.example.com/sms`.

`PUBLIC_URL` must match the URL Twilio calls exactly, because the app checks Twilio's request signature. `ADMIN_PASSWORD` protects `/admin` with basic auth. Set it before you deploy.

## Code map

```
server.js            routes: public pages, /sms webhook, simulator API, driver link, /admin
src/flow.js          the donor conversation state machine, scheduling, delivered/declined
src/converse.js      Claude conversation layer: reads messy texts, drives flow.js through tools
src/classify.js      photo/text → items (Claude structured outputs, keyword fallback)
src/match.js         need-led matching + drive progress
src/runs.js          pickup runs: lazy creation, signup cutoffs, capacity by units
src/time.js          New York time helpers (cutoffs, run dates)
src/driver.js        the per-run driver link: stops, route, stop actions
src/hours.js         receiving hours from free text, same-day check, next open times
src/settings.js      your home base address
src/deliveries.js    weekday deliveries from your place
src/sweep.js         reminders and expiry for quiet drop-off pledges
src/categories.js    item categories, restricted items and their messages
src/dropoff_sites.js real fallback drop-off sites per neighborhood (call to confirm hours!)
src/seed.js          zones (zips, pickup day/window/instructions), example nonprofits and needs
src/sms.js           outbound texts (Twilio or simulated), MMS download, signature check
src/views.js         server-rendered HTML
src/store.js         JSON-file store (replace with Postgres/Airtable when you outgrow it)
docs/WORKFLOW.md     how to run the pilot week to week
```

## Known limits (fine for a pilot, fix before scaling)
- The JSON-file store is single-process, so run one instance only.
- Route stops are sorted by zip and then address, not optimized. The Google Maps link handles turn-by-turn directions.
- Photos are classified but not stored, so the driver page shows descriptions, not images.
- Night-before reminders, driver confirmations and zone announcements are sent with buttons on the dashboard, not on a schedule. (The drop-off sweep does run hourly.)
- One driver (you): there's no volunteer signup or driver confirmation. Git history has the volunteer version (commit 6ea57d3) if you add drivers later.
- Receiving hours come from listings and some are flagged unclear. Call those places before relying on a same-day drop.
