# Rexperts Quote Builder

Internal tool for pricing EV and solar projects. Current scope: **Solar – Developer** pricing.

## Run locally

```bash
npm install
npm run dev        # API on :3001, app on http://localhost:5173
npm test           # pricing engine tests
```

Production: `npm run build && npm start` (serves the app and API on `PORT`, default 3001).

## How pricing works

- Each **house type** has plots, panel model/count, roof type, orientation, number of arrays, supply phase and an optional battery.
- **Inverter** is auto-selected: the cheapest inverter of the right phase (hybrid if there's a battery) whose AC rating × max DC:AC ratio covers the array (1.3, or 1.5 for east/west).
- **Mounting** is priced per panel by roof type, plus a charge per extra array. Flat-roof east/west uses ballasted per-panel pricing.
- **Mounting** rates per panel were built up from Midsummer component prices (rails, hooks, clamps,
  splices; K2 Dome for flat roofs). Flat roofs add **ballast blocks**: south-facing rows need more
  (and windbreakers) than east/west back-to-back frames.
- **Labour** (install, testing, commissioning) is read per system from a curve (`labour.flatCurve`,
  [panels, £] points, interpolated): about £800–£1,000 for a single house, falling per panel for larger
  systems. Pitched and flat are the same. Battery installation adds £300. Sites with several plots get
  a **multi-plot labour discount** (`labour.multiPlotDiscount` tiers), which can be overridden per quote.
- **Selling price (developer):** the solar system is sold as a package at **£1,500 per unit + £450 per
  panel** (`developerPricing`), the same for pitched and flat roofs, with +£90/panel for in-roof. The
  component lines keep their cost (shown with "Show costs & margin") to give the margin. Battery,
  scaffolding and extras are priced on top (cost + markup, or a fixed price per unit).
- **MCS certification** is an optional extra: £400 cost, charged at £500 per unit.
- **Safety net and minimum profit (developer):** profit is measured after a 10% safety net on all costs
  (`developerPricing.contingencyPct`). If a quote's profit is below £1,800 (`minProjectProfit`), the shortfall is
  added to the unit price, spread evenly over the units and rounded up to £50 per unit (`topUpRounding`).
  It is internal: customers only see the unit price.
- **Volume discount and minimum per unit (developer):** large sites get money off each unit
  (`developerPricing.volumeDiscount`: £100 for 10+ units, £200 for 25+), and every house type must make at
  least £1,200 profit per unit after the safety net (`minUnitProfit`); its unit price is raised if not.
  Both are internal: customers see only the unit price.
- **G99** applications are done by REX at no charge: the app flags when one is needed but adds no cost or line.
- **Electrical**: DC cable (metres per plot × £/100 m) plus a fixed per-plot amount for the DC isolator,
  generation meter and AC isolator with cabling. Work beyond the AC isolator is entered as an extra.
- **Scaffolding** is entered per house type (often not needed), or as a whole-site extra.
- Single-phase inverters over 3.68 kW trigger a **G99 application** line.
- Markup is applied per category; the app shows cost, sell price and margin.
- **Availability** is checked against total quantities across all plots.

All rates, markups and yields live in `data/settings.json`.

## Suppliers

Suppliers plug in via `server/suppliers/` (see `types.ts`).

**Midsummer Wholesale** is loaded from their trade price sheet (.xlsx). Use
**Upload Midsummer price sheet** in the app (bottom of the Pricing panel). The sheet is
parsed on the server and saved to `PRICE_DATA_DIR` (default `data/private/`), which is
**not committed**: this repo is public and trade prices must stay out of it.

What the importer does:
- Panels, inverters and batteries are read by column name, so column order can change.
- AC-coupled inverters (SolaX FIT) are skipped: they can't run a PV array.
- Battery modules that can't be used alone (slaves, bases, BMS/BMU boxes) are skipped;
  batteries that need one get a note telling the user to add it as an extra.
- Inverter + battery bundles become one product per battery size (up to 30 kWh).
- Max DC input isn't in the sheet, so it's assumed to be 150% of the AC rating.
- Midsummer doesn't publish stock, so availability shows "Confirm".

Products missing from the sheet (e.g. small string inverters) can be listed in
`PRICE_DATA_DIR/extra-products.json` (`{ "priceDate": "...", "products": [...] }`, same fields as the
catalogue, also not committed).

Until a sheet is uploaded, the app falls back to a fictional sample list (`data/sample-catalog.json`).

## Quote PDF

"Generate quote PDF" builds the customer PDF in the browser from REX's Canva **Commercial Solar
Quotation (master)** template, 11 pages. Fixed pages (About, Services, Solar & battery, Notes text,
Recent work) are copied as they are; these are filled in (`shared/quotePdf.ts`, content from
`shared/quoteDocs.ts`):

- Cover: site address, contact, client and date
- Scope of Works: heading and the nine scope rows
- Satellite Panel Layout: only when a layout image is uploaded with the quote
- Solar Production & Payback: residential only, with a monthly chart from `monthlyShare`
- Project Costing: itemised table, totals and payment schedule
- Notes & Exclusions: project-specific exclusions, VAT basis and payment terms

The Finance page is left out until finance (Warm Homes) is set up.

The template is kept on the server, not in git. After exporting a new version from Canva, prepare it with:

```bash
PRICE_DATA_DIR=/path/to/private npx tsx scripts/prepare-template.mts "REX Commercial Solar Quotation.pdf"
```

and upload the result on Team & data. This hides the placeholder text (needs `pdftoppm` and Python with
Pillow). If the template's layout changes, the positions in `TEMPLATE` (`shared/quotePdf.ts`) need updating.

## Logins

Every API route needs a signed-in user. Users live in `PRICE_DATA_DIR/users.json` (scrypt-hashed
passwords); sessions are signed cookies valid for 7 days. Roles: **admin** (team, data uploads and
quotes) and **staff** (quotes). On a fresh server the app shows a one-time setup screen that needs
`SETUP_CODE` to create the first admin; after that, admins add the team on the "Team & data" page.

## Deploying (Hostinger Node.js)

- Build: `npm run build` (front end to `dist/`, server bundle to `dist-server/index.mjs`)
- Start: `node dist-server/index.mjs`
- Environment variables:
  - `SESSION_SECRET` – long random string (keeps sign-ins valid across restarts)
  - Don't set `NODE_ENV=production` on Hostinger: it makes npm skip the build tools
  - `SETUP_CODE` – one-time code for creating the first admin
  - `PRICE_DATA_DIR` – a folder outside the website that survives redeploys (prices, template, users)
- After the first sign-in, upload the Midsummer sheet, the prepared quotation template and any extra
  products on "Team & data".


## Lead Gen tracker

The **Lead Gen** tab tracks prospecting alongside the outreach app. Each signed-in person has their own
plan and numbers, stored in `PRICE_DATA_DIR/leadgen/`.

- **Today**: daily, weekly and monthly tasks to tick off, plus progress bars against targets. The tick
  on the bar shows where you should be by now (pro rata through the week or month).
- **Numbers**: week-by-week and month-by-month totals (green = target met, red = missed), the last 14
  days, and typing in or correcting any day's numbers.
- **Tasks**: recurring daily/weekly/monthly tasks (each shows its last 7 periods), and one-off tasks
  with due dates.
- **Places**: where leads come from (directories, groups, areas, partners, events), with status and a
  count of leads from each.
- **Ideas**: write ideas down, then move each through New → Testing → Working / Parked / Didn't work,
  with progress notes.
- **Targets & setup**: the numbers tracked and their daily/weekly/monthly targets, and the key the
  outreach app uses.

**monday.com.** On *Targets & setup*, paste a monday.com API token (avatar → Developers → API
token). The server reads four boards every hour (and when the page is opened, if it's over 30 minutes
old) and replaces the tracker's monday.com numbers with what they show now (`server/monday.ts` has the
board and column ids):

- *REX AI Prospecting & Intelligence*: prospects found (new items, not the coverage log), prospects
  enrolled (reaching Actioned / Enrolled / In Sequence), Last Outreach.
- *My Commercial Leads*: leads added, Date Last Contacted, every email in Outreach Control's `sent`
  list (on the day it went), replies (Sequence State "Replied").
- *Commercial* and *Residential Enquiries & Sales*: enquiries (Date Received, and those from Cold
  Outreach), site visits, quotes sent, jobs won (Decision Date).

Changes with no date on the board (enrolled, replied, won without a decision date) count from the
day a sync first sees them; whatever is already there at the first sync is the starting point. The
Today page also lists what's waiting in monday.com: prospects to review, emails awaiting approval,
follow-ups due, enquiries to qualify and quotes to chase.

**Other apps.** Make a key on *Targets & setup*, then have the app (or a Zapier/Make step) send:

```
POST /api/leadgen/ingest
Authorization: Bearer <key>
{ "date": "2026-12-02", "metrics": { "emails_sent": 48, "replies": 3 } }
```

Each count replaces that day's outreach figure (send `"mode": "add"` to add instead), so running
totals through the day are fine. Several days at once: `{ "days": [{ "date": …, "metrics": … }] }`.
New metric ids appear automatically. Hand-typed numbers are kept separately and added on top.
