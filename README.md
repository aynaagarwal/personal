# Giving Loop: neighborhood donation matching (NYC pilot prototype)

Donors **text a photo** of something they'd otherwise throw out. The app works out what the item is, **matches it to a local nonprofit that has asked for it**, and lets the donor choose a **volunteer pickup on the neighborhood's pickup day** or **drop-off**. When the item arrives, the donor gets a thank-you text that says where it went.

Pilot zones: **Park Slope + Prospect Heights** (stoop pickups, Saturday), **Upper West Side** (doorman pickups, Saturday), and **SoHo** (residents and businesses, Wednesday).

> "Giving Loop" is a placeholder name. Set `BRAND_NAME` to rename it. All nonprofits in the seed data are **examples**. Replace them with your real partners and their needs lists before launch.

## What's in the prototype

| Page | Who it's for | What it does |
|---|---|---|
| `POST /sms` | Donors (real texts) | Twilio webhook that runs the text conversation |
| `/simulator` | You | A phone-style UI for testing the text flow without Twilio |
| `/give` | Donors | Web form alternative to texting (photo, description, zip, pickup or drop-off) |
| `/volunteer` | Volunteers | Sign up for a zone's pickup run |
| `/admin` | Coordinator | Stats, drive progress, pickup runs, incoming items, nonprofit needs, zone-wide texts, CSV export |
| `/admin/runs/:id` | Volunteer driver | Printable route sheet with a Google Maps route link and picked up / delivered buttons |

### The text conversation

```
Donor: [photo of coats]
Bot:   Hi! 👋 ... What's your zip code?
Donor: 11215
Bot:   Thanks! Looks like: 3 kids winter coats. What sizes are they?
Donor: 5 and 7, like new
Bot:   • 3 × kids winter coats: ✅ Brooklyn Family Shelter needs this: "Winter coats, kids sizes 4–14"
       How should it get there?
       1 = Volunteer stoop pickup Sat 9am–12pm
       2 = I'll drop it off myself
Donor: 1
Bot:   What's your street address (and apt #)?
Donor: 412 5th Ave Apt 2
Bot:   You're on the Sat, Dec 12 pickup... bag it, label it GIVE, put it on your stoop by 9am.
 ...Saturday...
Bot:   Your kids winter coats just arrived at Brooklyn Family Shelter. 💛 The Park Slope Coat Drive is now at 23/40!
```

How the flow is designed:
- **A photo and a zip code are enough to start.** Anything sent before the zip is remembered, so donors never have to resend it.
- **The bot asks at most one follow-up question**, and only when the answer changes where the item can go (condition, kids' size, whether it works).
- **Exact matches go straight through; close matches are checked first.** If an item is in the right category but isn't on the nonprofit's list (a pillow, when they asked for sheets, towels and blankets), the donor gets the nonprofit's phone, email and a link to a pre-written email (`/ask/:id`). The donor replies YES once the nonprofit agrees, or OTHER to send the item to the general reuse partner. A coordinator can do the same from the dashboard with "They said yes" / "They said no". Each need has an `accepts` list of item words that defines an exact match.
- **Items are matched to needs first.** Open needs in the same zone come first, then drives, then urgent and least-filled needs. When no nonprofit asked for an item, it goes to a **fallback drop-off site in the donor's own neighborhood** that takes that kind of item (`src/dropoff_sites.js`, drawn from the "NYC Donation Collection List" doc: Housing Works, Big Reuse, Little Essentials, Brooklyn Book Bodega, CHiPS, St. Mary's, Sean Casey, Cathedral Community Cares, ACC Manhattan, the Bowery Mission, Career Gear, Animal Haven, the Family Justice Centers, plus citywide New York Cares Coat Drive and Materials for the Arts). Sites can prefer, require or exclude item words (kids' books, office tech only, no pillows). Worn textiles go to the neighborhood's Greenmarket textile collection. If nothing real fits, the donor is told we couldn't find a place and is encouraged to try a local Buy Nothing group or ask neighbors before disposing of it.
- **Items partners won't take get a useful answer**: car seats, cribs, mattresses, large appliances and hazardous waste each get a specific reason and a better place to take them.
- **Zip codes outside the pilot** go on a waitlist, which shows you where to expand next.
- Keywords: `NEW` starts over, `DONE` confirms a drop-off, `YES` / `OTHER` answer a close match, `HELP`, `STOP`.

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
server.js            routes: public pages, /sms webhook, simulator API, /admin
src/flow.js          the donor conversation state machine, scheduling, delivered/declined
src/converse.js      Claude conversation layer: reads messy texts, drives flow.js through tools
src/classify.js      photo/text → items (Claude structured outputs, keyword fallback)
src/match.js         need-led matching + drive progress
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
- Photos are classified but not stored, so volunteers see descriptions, not images.
- Night-before reminders and zone announcements are sent with buttons on the dashboard, not on a schedule.
