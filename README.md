# Scotland's grid

A live map and history of Scotland's electricity: what is made, what is used, where the power lines fill up, what that costs, what is being built, and what makes up the price of a unit.

The page has eight tabs:

| Tab | What it shows |
|---|---|
| The grid today | The map of power lines and bottlenecks, then key facts and the four limits |
| What's coming | Wind farms and power lines being built, when, and how much more power could get through |
| Planning | How long permission takes compared with building, what delay costs, and what is changing |
| Projects map | Every renewable project, with filters, a searchable list, links to the grid data and each wind farm's turbines |
| Unit price | What makes up the price of a unit |
| Pricing and ownership | A separate Scottish price and public ownership, with estimates and arguments on both sides |
| Data | Costs, supply and every wind farm, for the dates you pick |
| Sources | Where the numbers come from and what is estimated |

Colours are set once, at the top of `web/style.css`, and both maps and all the charts read them from there. The main ones keep one meaning in the charts of the power system:

- blue: wind power
- orange: a bottleneck, or wind switched off
- purple: gas, and the cost of buying power
- pink: storage
- green: new lines, and savings

Charts of time or stages, such as the planning tab's, use steps of the same blue, with green for building. The projects map gives each type its own shape as well as a colour. The base is a pastel saltire blue, and the page looks the same whether a device is set to light or dark.

Every tab except Data uses the last 12 months. The wording is meant to stay neutral: state the figure, say if it is an estimate, and link the source. Claims by companies or campaigns go under further reading.

## Run it

You need Python 3.10 or newer.

```
python3 -m venv .venv
.venv/bin/pip install -r requirements.txt        # Windows: .venv\Scripts\pip
.venv/bin/python -m gridscot                     # Windows: .venv\Scripts\python
```

Open http://127.0.0.1:8000. The live map appears within a minute. History fills in from yesterday backwards, a year by default (`--days 730` for two). Everything is kept in `data/grid.sqlite`, so later starts are quick. No API keys are needed.

## How it stays up to date

Nothing here needs Claude, or anyone at a keyboard. The program checks each source on its own timetable while it is running:

| Data | From | Checked |
|---|---|---|
| Output now | Elexon | Every 5 minutes |
| Payments, prices and metered output | Elexon | Every hour |
| Demand, line limits and official costs | NESO | Every 6 hours |
| Renewable projects | UK Government planning database (new edition each quarter) | Every day |
| Connection dates for planned wind farms | NESO's connection register (changes twice a week) | Every day |
| Parts of the unit price | Ofgem's price cap models (new each quarter) | Every day |
| Large applications still undecided | Scottish Government consents register | Every week |
| Onshore wind farm sites | NatureScot | Every week |

The last five are in `gridscot/updates.py`. When one changes, everything that depends on it is worked out again: the projects map, the forecast, the planning times, the pairing of projects with power stations.

**New data is tested first.** For example, a project list that has lost more than 3% of its projects is refused, and so is a unit price whose parts do not add up. If a test fails, the site keeps the data it had, says so under Sources, and tries again later.

There are two ways to keep it running.

**On GitHub, free and with no computer of your own.** `.github/workflows/update.yml` rebuilds the site every three hours and puts it on GitHub Pages.

1. Put this folder in a GitHub repository, on a branch called `main`. On a free account the repository has to be public for GitHub Pages to work. The site itself is public either way. GitHub's upload page takes 100 files at a time and skips names that start with a dot. For a browser upload, send `web/projects/relief` as one file, `web/projects/relief.zip`, and add `.github/workflows/update.yml` last with Add file, then Create new file.
2. In the repository, open Settings, then Pages, and set Source to GitHub Actions.
3. Open Actions and choose "Update the site". It starts by itself after an upload, or with Run workflow. The first run takes about 15 minutes, because it fetches a year of history.

New data is saved to the repository, so its history shows what changed and when. GitHub emails you if a run needs a look. "Right now" on the map is as old as the last run. GitHub can pause timetables in public repositories after 60 days with no activity. The weekly data updates should prevent that, and if it happens one click under Actions restarts it.

**On a computer that stays on.** Run `python -m gridscot --host 0.0.0.0` as a service. "Right now" is then at most five minutes old. Put a web server such as Caddy or nginx in front of it if it is public.

These commands do one part at a time:

- `--update` checks the slower sources now. Add `--if-due` to skip any checked recently.
- `--fetch-only` fills in the half-hourly history, then stops.
- `--snapshot FOLDER` saves the page with its data frozen, as plain files. The projects map loads its own files, so it needs any simple web server, such as `python -m http.server` in that folder. The other tabs open straight from disk.

A saved copy, such as the one on claude.ai, does not update itself.

### What still needs a person

- **Turbine positions.** The councils' maps and the case files have to be matched to projects by hand.
- **New offshore wind farms.** One nobody has paired with the connection register gets a typical date, marked as an estimate, until it is added to `OFFSHORE` in `gridscot/pipeline.py`. `--update` names any that need it.
- **Power line upgrades and NESO's yearly forecast** (`upgrades.json`), **transmission charges** (`facts.json`), and figures quoted from reports (`planning.json`, `ownership.json`). These come from documents published about once a year. All are in `gridscot/reference/`.
- **New power stations** are counted automatically, but have no place on the map until added to `stations.csv`.

## How the cost is worked out

When a line is full, two payments follow.

| | What | Where it comes from |
|---|---|---|
| Switch-off | Scottish wind farms are paid to stop | **Measured.** Accepted bid volumes and cashflows, Elexon |
| Replacement | A plant beyond the bottleneck is paid to start | **Estimated.** Per half hour: the energy switched off, times the average price of all energy bought elsewhere in Great Britain, never more than was bought |

A farm can also *pay* to be switched off. Farms on fixed-price contracts hand back the difference when the market is above their price, but only on what they generate, so stopping can suit them. The page shows these payments separately.

As a check, the page also shows NESO's own total for all full lines in Great Britain over the same days. The estimate here covers Scottish wind only, so it should come out lower.

## How the cost is shared between bottlenecks

On the map, the dashed line is where NESO measures a limit. It is not a power line. The orange lines are the real power lines that cross it, worked out by `tools/bottleneck_lines.py`.

NESO publishes, for each half hour, how much power wants to cross each limit and how much fits. Four limits stand between the Highlands and the Midlands: B2, B4, B6 (the border) and B7a (in the north of England).

- Each half hour's cost is split by which wind farms were switched off. Farms are only counted at limits they sit behind.
- When several limits are over, the excess is shared layer by layer. If one line is 1 GW over and another 3 GW over, the first 1 GW is shared equally and the next 2 GW is down to the second.
- If no limit was over, the cost is shown separately. It is local lines, or balancing the whole system.
- NESO's own figure for each limit is lower, because it books only part of its total that way. The page shows it beside ours.

**The dataset names map to NESO's boundaries like this.** SSEN-S is B2, SSE-SP is B4, SCOTEX is B6 and SSHARN is B7a. The match comes from NESO's constraint diagrams.

## How upgrade savings are worked out

The period is replayed with the upgrade's capacity added at each limit it goes round. What is left over the tightest limit is the cost that remains. The same is done with NESO's planned capability for each year to 2035. It assumes the same weather, wind farms and prices, so it does not count the new wind farms that will use some of the room.

The household figures (£60 more, £120 saved) are Ofgem's, as set out by the National Audit Office in September 2026. They are not worked out here.

## How power from future wind farms is worked out

`outlook` in `gridscot/analysis.py` replays the last 12 months for each year to 2035 with planned wind farms and lines added.

- **Which farms:** every Scottish wind farm of 10 MW or more that is being built, has permission or has applied, from the UK Government's planning database. It is the same list as the projects map. The page shows three cases, from only those being built to all of them.
- **When:** the date in NESO's connection register, moved later if a farm could not be built that fast. A quarter of the onshore capacity is not in the register under a name that matches, so it gets a typical date from past projects.
- **Where:** each farm counts only at the limits its power would pass. A few offshore farms in Scottish waters connect in England and pass none, or only the last.
- **How much:** the same output per MW, half hour by half hour, as existing farms of that type on that side of Scotland, before any switching off.
- **What fits:** each limit rises by what NESO plans to add. The most over any one limit is held back.

On last year's grid it gives 12.0 TWh held back, against 12.6 TWh really switched off. On the windiest days in 2035 it has 20 to 40 GW wanting to cross the border, depending on what is built. NESO's figure is 31 GW.

It keeps demand, weather, storage and other plants as they were, except that Torness closes in 2030. It shows what the lines could carry, not whether anyone would need the power.

`gridscot/pipeline.py` works out the dates. Offshore farms are paired with the register by hand at the top of that file.

## The projects map

`web/js/projects.js` and `web/projects.css` are the map, and `web/projects/` is its data. Nothing is loaded from elsewhere. The files load the first time the tab is opened.

| File | What it is | How it is refreshed |
|---|---|---|
| `repd_scotland.csv` | Scottish projects in the UK planning database | Automatically |
| `naturescot_windfarms.csv`, `naturescot_footprints.json` | Onshore wind farm sites | Automatically |
| `layouts.csv`, `turbines.csv` | Wind farm layouts and turbine positions, from Highland and North Ayrshire councils and Energy Consents case files | By hand. They were collected for the original Scottish renewables map |
| `heatmap_supply.csv` | Scotland Heat Map supply points, November 2023 | By hand |
| `base.json` | Council areas and nearby coasts, simplified | Rarely changes |
| `relief/`, `relief.json` | Hill shading behind the turbines | `python tools/relief.py` draws squares for new projects. Without it a new site has a plain background |

A project's pop-up joins three things:

- **Its record** in the planning database, with the time between each stage.
- **Its connection**, for wind farms of 10 MW or more that are not yet running: the year, and which bottlenecks its power has to pass, from the same work as the forecast. The pop-up says when the year is an estimate.
- **Its output and payments**, for projects paired with a power station on the grid map. `gridscot/projects.py` pairs them by type, name and distance, with a short list done by hand. A power station can cover several phases of a wind farm, and the pop-up says so when its size is much larger.

## How the planning times are worked out

`gridscot/planning.py` takes the middle project of those that finished each stage since 2015, from the same planning database. The database has no scoping dates, so those come from the Scottish Government's consents register at energyconsents.scot. Requests were matched by name to applications of 45 MW or more, which found 46 of 181. They are in `gridscot/reference/scoping.csv`.

- Farms that were refused or are still waiting are not counted, so real waits are probably longer.
- Different farms are counted at each stage, so adding the stages gives only a rough total.
- "Waiting over three years" counts applications of 50 MW or more with no decision in the database, less any the consents register shows as decided.

New scoping dates are added to `scoping.csv` by hand. The other figures in `gridscot/reference/planning.json` come from the reports linked in it and are typed in by hand.

## How the Scottish price is worked out

`own_price` in `gridscot/analysis.py` replays each half hour with a separate wholesale price for Scotland. It matches the GB price until more power wants to go south than the line can carry, then drops. How far it drops is a judgement, so the page shows a range:

- **Smaller drop:** £40 a MWh when the border limit is full.
- **Bigger drop:** £0 when the border or the north of England limit is full. Half the wind switched off cost more than £14 a MWh to stop, so it would have run at a price of zero.

Prices already below those levels are left alone. The average is weighted by what Scotland used, and only the energy part of the price cap moves with it. Demand, weather and wind farms stay the same, so it leaves out new demand that cheap power would attract, higher top-ups for farms on fixed contracts, and the lower cost of bottlenecks.

## How the ownership figures are worked out

`sales` values each half hour's exports and generation at that half hour's GB price. The rest comes from `gridscot/reference/ownership.json`, which also holds the sources:

- **Wind at cost:** market value less the price new wind farms accepted in the 2026 auction, raised 6% for inflation. No public source gives the running cost of each existing farm. Nuclear, hydro and subsidies are not counted.
- **Networks:** shareholders' 2024-25 return from Ofgem, less 2.3% on the same equity.
- **Supplier:** the profit Ofgem allows in the price cap.

What farms on fixed-price contracts pay back or receive is not included. The Low Carbon Contracts Company publishes it.

## How the unit price is split

`gridscot/unit_price.py` reads three of Ofgem's spreadsheets for the newest price cap: the cap level model, and annexes 2 (wholesale) and 3 (electricity networks). The parts must add up to Ofgem's published unit rate, or the new figures are refused.

## What the "fixes" chart assumes

It replays the half hours that happened, with one thing added.

- **More line** saves both payments. It is assumed to relieve whichever boundary is full.
- **Storage in Scotland** saves only the switch-off payment, because England still needs replacement power in that half hour. Stored energy is worth the market price later, less 15% losses.
- **Flexible demand in Scotland** saves only the switch-off payment.
- Farms that pay to be switched off count as no saving.

It counts savings only, not the cost of building anything. It saves a little more than the upgrade figures above, because it assumes the new line is always in the right place.

## Known gaps

- Metered output arrives about a week late. The live map uses declared plans adjusted by grid operator instructions.
- Scottish demand is net of small wind and solar on local networks. The live figure is estimated from Scotland's usual share.
- Over the past year the stations counted made about a tenth less than demand plus exports imply. Some generation is therefore missing, probably smaller units without their own market meter.
- Many planned wind farms will be late or never built. Of the onshore wind applied for between 2005 and 2017, 41% is running.
- Power line costs, dates and stages in `gridscot/reference/upgrades.json` are entered by hand and need checking when NESO updates its list.
- NESO's limits are day-ahead forecasts. They explain most of the wind switched off, but not every half hour.
- Most onshore lines have no published cost of their own. They are part of larger programmes.
- Seventeen current projects, including some of the largest planned at sea, have no published coordinates. They are in the projects list but not on the map.
- Turbine positions are published for only some wind farms. Those read from case files were read automatically and need checking against the document named.
- Station positions were placed by hand and are approximate. New units are recognised automatically but have no position until added to `gridscot/reference/stations.csv`.

## Layout

```
gridscot/sources.py    clients for Elexon and NESO
gridscot/units.py      which units are Scottish, and where they stand
gridscot/ingest.py     fetch and store
gridscot/analysis.py   costs, bottlenecks, what-if
gridscot/updates.py    looks for new editions of the slower data, tests them and swaps them in
gridscot/projects.py, pipeline.py, planning.py, sites.py, unit_price.py    rebuild each part
gridscot/reference/    stations, bottlenecks, unit price, upgrades, ownership and planned wind farms, with sources
web/projects/          the projects map's data and hill shading
tools/                 redraw the bottleneck lines and the hill shading
.github/workflows/     the timetable for GitHub
web/                   the page: plain HTML, CSS and JavaScript, no build step
tests/                 python -m pytest
```

Some station positions were checked against the open Power Station Dictionary (OSUKED).

Contains BMRS data © Elexon Limited copyright and database right. Supported by National Energy SO Open Data. Coastline contains OS and National Statistics data © Crown copyright and database right. Power lines © OpenStreetMap contributors, available under the Open Database Licence, taken from Overture Maps. The projects map contains public sector information licensed under the Open Government Licence v3.0, including NatureScot, Highland Council and North Ayrshire Council information. Its hill shading is drawn from Mapzen terrain tiles, including Copernicus EU-DEM and SRTM data.
