# Pilot workflow: how to run Giving Loop in NYC

This playbook covers the people side of the pilot. The app supports each step, and the screen to use is noted in brackets.

## Roles

| Role | How many | What they do |
|---|---|---|
| **Coordinator** (you) | 1 | Keeps needs lists current, sends announcements, drives every pickup, delivers to nonprofits |
| **Nonprofit contact** | 1 per partner | Sends needs (item, quantity, condition, deadline) and accepts or declines items when they arrive |
| **Block captain / building partner** | 2–5 per zone | Promotes drives in their PTA, building, congregation or Buy Nothing group |

## Weekly rhythm (you do the driving)

Pickup windows are set so one person can cover everything: **Park Slope + Prospect Heights Saturday 9am–12pm**, then the **Upper West Side Saturday 2pm–5pm**, and **SoHo Wednesday 10am–2pm**. After each route, drop items at any place that's open that day (the driver link lists them); everything else goes home with you for a weekday delivery.

| When | What | Where in the app |
|---|---|---|
| **Once** | Enter your home address under **Your home base**. Call the places flagged "need a call before delivering". | `/admin` |
| **Monday** | Check in with each nonprofit. Update quantities, add new needs, pause ones that are filled. Monday 8pm is SoHo's cutoff. | `/admin` → Nonprofit needs |
| **Tuesday** | Send the zone announcement naming 1–2 specific needs ("40 kids need coats"). Send SoHo's reminders. | `/admin` → Announce, Send reminders |
| **Wednesday** | SoHo pickup (same steps as Saturday below). | `/driver/:runId/:token` |
| **Tuesday–Thursday** | Texts come in and items get matched. Donors pick this week's or next week's pickup. Watch "Incoming items" and **Needs another option**. | `/admin` |
| **Tuesday–Thursday** | Deliver what's waiting at your place. Each batch shows the place's next open times, directions, and "Call first" where needed. Print the delivery list, tap **Out for delivery**, get the signature, then **Delivered (all)**: every donor gets their thank-you text. | `/admin/deliveries` |
| **Thursday 8pm: signup cutoff** | This Saturday's runs close; new donors are offered the next two weeks. Check the load on each run. | `/admin` → Upcoming pickup runs |
| **Friday evening** | Tap **Send reminders** for both Saturday runs (donors can reply SKIP to move a week, or DROPOFF). Open each route sheet and tap **Copy driver link** to have it on your phone. | `/admin` → Send reminders, Route sheet |
| **Saturday morning** | Park Slope route. Per stop: **On my way** (hand-off stops), **Picked up**, **Not found** (the donor can reply 1 for next week or 2 to drop off), or **Can't take** (wet, stained, broken, not as described; the donor gets a kind text). Then drop off at any place listed under **Drop off today** and tap **Delivered here**. | `/driver/:runId/:token` |
| **Saturday midday** | Drop the rest at home (**Dropped off at home**) and head to the Upper West Side. | `/driver/:runId/:token` |
| **Saturday afternoon** | Upper West Side route, same steps. | `/driver/:runId/:token` |
| **Sunday–Monday** | Check over what's at home. Decline anything that didn't survive the trip (the donor is told kindly). Review the numbers and post the drive's progress. | `/admin/deliveries`, `/admin` stats |

**SoHo** business stops are always hand-offs, so tap **On my way** before arriving.

**Needs another option:** check this dashboard list daily. These donors replied 3 ("neither works") and told us what would (an evening, a Sunday, help with stairs). Text them if you or a block captain can make it work, then tap **Mark handled**. If several ask for the same thing, that's a sign to add a second pickup window.

**Drop-off donors** who go quiet get one reminder with the address and hours after 2 days. After 7 days with no DONE, the pledge is released (the need reopens) and they get one "no worries" text. The dashboard's **Drop-offs expected this week** table shows what each nonprofit should see walk in.

**Big items:** large furniture isn't picked up while a zone's `pickup_allows_large` is false; donors are offered drop-off with a one-line reason.

## Before launch: checklist for each zone

**All zones:** call every fallback drop-off site in `src/dropoff_sites.js` (and in the dashboard's "Fallback drop-off sites" table) to confirm hours, phone and what they take. Clear every ⚠️ note. Then re-check every 1–2 months, because hours and accepted items change often.

**Park Slope + Prospect Heights (launch first, in January)**
- [ ] 2 nonprofit partners with written needs lists (for example, a family shelter and a resettlement office)
- [ ] Post in Park Slope Parents and 2+ school PTA newsletters
- [ ] Flyer on the Park Slope Food Coop bulletin board, plus a table at the Grand Army Plaza Saturday greenmarket
- [ ] Recruit 3 block captains, from PTA parents and Buy Nothing admins
- [ ] A car for Saturdays (yours, a Zipcar, or a rented van for big weeks)

**Upper West Side (late January)**
- [ ] 2–3 doorman buildings signed up. Pitch to the managing agent: "a giving bin in the package room, one pickup a month, no work for staff beyond holding bags labeled GIVE."
- [ ] Flyer in each building's mailroom or elevator with the text number
- [ ] 1 local congregation or community group as a partner
- [ ] A story pitched to the West Side Rag (local news site)

**SoHo (February, weekday pickups)**
- [ ] 3–5 retail or showroom partners for surplus and samples. Offer a quarterly impact report.
- [ ] 1–2 co-op loft boards
- [ ] Recipient partners for professional clothing and furniture
- [ ] Keep Wednesday 10am–2pm free for SoHo pickups

## What to say: copy for each channel

**Sticker for trash rooms and dumpsters**
> Still good? Don't toss it. 📱 Text a photo to (XXX) XXX-XXXX. A neighbor in need will get it.

**PTA / listserv post**
> Our neighborhood's family shelter needs **40 winter coats (kids 4–14)** by Dec 22. Text a photo of what your kids have outgrown to (XXX) XXX-XXXX. Leave it on your stoop Saturday morning and we'll pick it up. We're at 12/40!

**Pitch to a building manager**
> We run a monthly neighborhood donation pickup. Residents text a photo, we match items to local nonprofits that asked for them, and we collect everything from your package room on one Saturday a month. Your staff only needs to hold bags labeled GIVE. We'll send you a short impact summary you can share with your board.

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
- **Stops per run and driving hours per item.** Track these to see whether batching is paying off.
- **Waitlist zip codes.** These show where to expand next.

## After the pilot
- Automate the Tuesday announcement, Thursday driver confirmations and Friday reminders on a schedule.
- Give each nonprofit its own login for updating needs and accepting deliveries.
- Store photos so drivers and nonprofits can see items before pickup.
- Move data from the JSON file to Postgres or Airtable.
- Integrate with the city's bulk-pickup booking, if the city will partner.
