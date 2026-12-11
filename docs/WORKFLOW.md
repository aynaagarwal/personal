# Pilot workflow: how to run Giving Loop in NYC

This playbook covers the people side of the pilot. The app supports each step, and the screen to use is noted in brackets.

## Roles

| Role | How many | What they do |
|---|---|---|
| **Coordinator** (you) | 1 | Keeps needs lists current, sends announcements, assigns volunteers, marks items delivered |
| **Nonprofit contact** | 1 per partner | Sends needs (item, quantity, condition, deadline) and accepts or declines items when they arrive |
| **Block captain / building partner** | 2–5 per zone | Promotes drives in their PTA, building, congregation or Buy Nothing group |
| **Volunteer driver** | 2 per run, plus on-call backups | Confirms by text on Thursday, drives one route (about 2–3 hours) to the hub |

## Weekly rhythm (Saturday zones: Park Slope + Prospect Heights, Upper West Side)

Each zone has one fixed pickup window and, by default, a **hub**: Saturday pickups go to the hub, get sorted, and reach each nonprofit on a weekday. (A zone set to `same_day` skips the hub and drivers deliver on Saturday.)

| When | What | Where in the app |
|---|---|---|
| **Monday** | Check in with each nonprofit. Update quantities, add new needs, pause ones that are filled. | `/admin` → Nonprofit needs |
| **Tuesday** | Send the zone announcement naming 1–2 specific needs ("40 kids need coats"). | `/admin` → Announce |
| **Tuesday–Thursday** | Texts come in and items get matched. Donors pick this week's or next week's pickup. Watch "Incoming items" for anything odd. | `/admin` |
| **Thursday 8pm: signup cutoff** | This Saturday closes; new donors are offered the next two weeks. Tap **Ask drivers to confirm**. Each driver replies YES or NO; a NO frees the spot. The **Confirmed** column is red until 2 drivers say YES. If short, tap **Text backups**: the first backup to reply YES joins and the others are told it's covered. | `/admin` → Upcoming pickup runs |
| **Friday evening** | Tap **Send reminders**. Donors can reply SKIP to move to next week. Open the route sheet, tap **Copy driver link** and text it to both drivers. | `/admin` → Send reminders, Route sheet |
| **Saturday** | Drivers open the link (it works until 11:59pm that night and shows only their run). Per stop: **On my way** (hand-off stops), **Picked up**, **Not found** (the donor can reply 1 for next week or 2 to drop off), or **Can't take** (wet, stained, broken, not as described; the donor gets a kind text). At the hub they tap **Unloaded at hub**. | `/driver/:runId/:token` |
| **Sunday–Monday** | Sort and check everything at the hub. Decline anything that didn't survive the trip (the donor is told kindly). Review the numbers and post the drive's progress. | `/admin/deliveries`, `/admin` stats |
| **Tuesday–Thursday** | Deliver to each nonprofit during its receiving hours. Print the delivery list, tap **Out for delivery**, get the signature, then tap **Delivered (all)**: every donor gets their thank-you text. | `/admin/deliveries` |

**SoHo (Wednesday pickups) runs the same steps three days earlier:** Monday 8pm cutoff and driver confirmations, Tuesday reminders, Wednesday pickups to the hub, Thursday–Friday sort and check, and deliveries in each nonprofit's next receiving hours. SoHo business stops are always hand-offs, so drivers text before arriving.

**Needs another option:** check this dashboard list daily. These donors replied 3 ("neither works") and told us what would (an evening, a Sunday, help with stairs). Text them if a volunteer or block captain can make it work, then tap **Mark handled**. If several ask for the same thing, that's a sign to add a second pickup window.

**Drop-off donors** who go quiet get one reminder with the address and hours after 2 days. After 7 days with no DONE, the pledge is released (the need reopens) and they get one "no worries" text. The dashboard's **Drop-offs expected this week** table shows what each nonprofit should see walk in.

**Big items:** large furniture isn't picked up while a zone's `pickup_allows_large` is false; donors are offered drop-off with a one-line reason.

## Before launch: checklist for each zone

**All zones:** call every fallback drop-off site in `src/dropoff_sites.js` (and in the dashboard's "Fallback drop-off sites" table) to confirm hours, phone and what they take. Clear every ⚠️ note. Then re-check every 1–2 months, because hours and accepted items change often.

**Park Slope + Prospect Heights (launch first, in January)**
- [ ] 2 nonprofit partners with written needs lists (for example, a family shelter and a resettlement office)
- [ ] Post in Park Slope Parents and 2+ school PTA newsletters
- [ ] Flyer on the Park Slope Food Coop bulletin board, plus a table at the Grand Army Plaza Saturday greenmarket
- [ ] Recruit 3 block captains, from PTA parents and Buy Nothing admins
- [ ] 2 volunteer drivers for the first Saturday (a rented van or Zipcar works)

**Upper West Side (late January)**
- [ ] 2–3 doorman buildings signed up. Pitch to the managing agent: "a giving bin in the package room, one pickup a month, no work for staff beyond holding bags labeled GIVE."
- [ ] Flyer in each building's mailroom or elevator with the text number
- [ ] 1 local congregation or community group as a partner
- [ ] A story pitched to the West Side Rag (local news site)

**SoHo (February, weekday pickups)**
- [ ] 3–5 retail or showroom partners for surplus and samples. Offer a quarterly impact report.
- [ ] 1–2 co-op loft boards
- [ ] Recipient partners for professional clothing and furniture
- [ ] Weekday volunteer(s), or budget for a paid courier

## What to say: copy for each channel

**Sticker for trash rooms and dumpsters**
> Still good? Don't toss it. 📱 Text a photo to (XXX) XXX-XXXX. A neighbor in need will get it.

**PTA / listserv post**
> Our neighborhood's family shelter needs **40 winter coats (kids 4–14)** by Dec 22. Text a photo of what your kids have outgrown to (XXX) XXX-XXXX. Leave it on your stoop Saturday morning and a volunteer will pick it up. We're at 12/40!

**Pitch to a building manager**
> We run a monthly neighborhood donation pickup. Residents text a photo, we match items to local nonprofits that asked for them, and a volunteer collects everything from your package room on one Saturday a month. Your staff only needs to hold bags labeled GIVE. We'll send you a short impact summary you can share with your board.

**Pitch to a nonprofit**
> Tell us exactly what you need, in what quantity, and by when. We'll only send you those items, batched into one delivery a week, and you can decline anything that isn't right. Each month you'll get an impact report to use in grant applications.

## Rules for nonprofits (these protect the partnerships)
1. **Only send items they asked for.** Every match is tied to a posted need, except items routed to the general reuse partner.
2. **They can always decline.** Use the "Declined" button, which releases the pledge and tells the donor kindly.
3. **One batched delivery a week**, during their receiving hours, with a printed list they sign.
4. **Pause needs that are filled**, the same day.

## What to measure (dashboard stats and CSV export)
- **Repeat donors.** This is the main signal. If people give twice, the product works.
- **Match rate**: the share of items offered that have a real home. Below about 60% means needs lists are too narrow or the categories are wrong.
- **Decline rate** at nonprofits. Above about 10% means the follow-up question or the condition rules need work.
- **Stops per run and volunteer hours per item.** Track these to see whether batching is paying off.
- **Waitlist zip codes.** These show where to expand next.

## After the pilot
- Automate the Tuesday announcement, Thursday driver confirmations and Friday reminders on a schedule.
- Give each nonprofit its own login for updating needs and accepting deliveries.
- Store photos so drivers and nonprofits can see items before pickup.
- Move data from the JSON file to Postgres or Airtable.
- Integrate with the city's bulk-pickup booking, if the city will partner.
