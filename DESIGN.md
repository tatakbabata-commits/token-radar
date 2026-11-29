# Token Radar design

Token Radar is the entry for make.fun's [Build the best token launch radar](https://make.fun/bounty/token-radar-01) competition. Ranking estimates the hypothetical token value of protocols on the snapshot date.

## 1. Competition contract

The grader runs `node main.ts` in a fresh, network-disabled container. Node.js 22.18 or later runs the entry directly with the standard library. The entry reads `/input/snapshot.json` and writes the following files to `/output`:

| Output | Contents |
| --- | --- |
| `board.json` | Ranked `{ rows: [...] }` with value breakdowns and farm steps |
| `data.js` | The same rows, comparison rows, and snapshot metadata for `window.RADAR` |
| `dashboard/` | Local HTML, CSS, and JavaScript |
| `screenshots/` | Three PNG fixture files for the board, detail view, and filtered view |
| `dossier.json` | The dashboard source and screenshot images assembled with the kit's byte-identical `buildDossier` |

Local runs accept a snapshot file or its directory through `--input` and an output directory through `--output` or `MAKEFUN_OUTPUT_DIR`. The output flag wins over the environment variable. The entry writes the dossier after copying the assets so the grader can rebuild it from the same files.

The competition gate checks coverage of every watchlist slug, 100–4,000 unique board rows within 8 MiB, sequential ranks, varied whole-dollar values ordered by rank, and 3–12 farm steps of 20–600 trimmed characters per row. It also checks dashboard files and offline references, accepts 3–4 screenshots within its image limits, and rebuilds the dossier for a byte comparison. The dossier cap is 1.5 MiB and its embedded source text cap is 65,536 bytes.

## 2. Sealed snapshot

The kit snapshot contains 758 DefiLlama protocols with TVL of at least $5 million as of November 14, 2026. Each record carries the slug, name, category, chains, TVL, seven-day TVL change, market cap, first tracked date, CoinGecko ID, and symbol. The snapshot watchlist has 40 slugs and a $50 million TVL floor. Its presence on the board is a coverage check and a filter.

Each amount, peer sample, age, and chain count comes from these fields. The snapshot can omit token details or listing dates. The board describes what that record supports, and dates and market caps stay fixed across runs.

## 3. Valuation model v2

A record is pre-token when market cap, CoinGecko ID, and symbol are all null. Ranking excludes derivative-product categories (Bridge, Canonical Bridge, Liquid Staking, Liquid Restaking, Restaked BTC, and CEX), generic version suffixes, and the whole words “wrapped”, “staked”, and “staking”. Those rules reproduce phase one's ranked universe on the sealed snapshot without a list of exchange or protocol names. The board has 198 entries, including every watchlist slug. Of these, 60 meet the $50 million TVL floor and 138 fall below it.

Use the live records with positive market cap and TVL to build the market-cap/TVL sample. Select a category's median when it has at least four samples. Otherwise use the overall median, about 0.214× on the sealed snapshot. Clamp the selected multiple to [0.03, 1.5] after computing the median. If there are no observations, use the 0.03 floor.

| Factor | Calculation |
| --- | --- |
| Peer-priced base | TVL × selected market-cap/TVL multiple |
| Momentum | 1 + 0.35 × clamp(seven-day TVL change, −50, 100) ÷ 100. Missing change uses 0%. |
| Maturity | 0.65 + 0.35 × min(age in days, 1095) ÷ 1095. Age is measured from the first tracked date in UTC and uses 300 days when unavailable. |
| Breadth | 1 + 0.03 × clamp(number of chains − 1, 0, 5). |

Multiply the base by momentum, maturity, and breadth, round to whole dollars, and enforce a $1 minimum. Sort by value descending and slug ascending for ties. Each row retains the base value, multiple, sample size, sample scope, clamped growth input, age, and all factors at calculation precision. The dashboard formats those numbers for display.

## 4. Farm plans

Each of the six steps includes an action, estimated cost, and time. The protocol's category sets the actions, estimated transaction counts, and weekly schedule. The first listed chain selects a fixed per-transaction fee allowance, with a $2 fallback. TVL sets the capital budget at $250 from $5 billion, $150 from $1 billion, $100 from $100 million, and $50 below that.

1. Find the official app and set up a dedicated wallet. Keep the recovery phrase offline and check the app's fee quote.
2. Open a category-appropriate position if the terms fit the budget. For example, lending uses asset supply, DEXs use pool liquidity, and curator protocols use vaults. Categories without a position template use a no-capital preview or test action.
3. Follow the category's weekly check or action for the stated number of weeks. The step lists the minutes per week and any transaction allowance.
4. Check the official app for rewards, eligible actions, and claim dates.
5. Close or review the position at the end of the schedule and account for any settlement wait.
6. Log the wallet, dates, transaction hashes or quotes, and actual fees.

Costs and time commitments are planning estimates. The snapshot has no fee quotes, rewards, or eligibility fields.

## 5. Dashboard

The dark radar theme uses green for value and positive movement and amber for watchlist markers. The statistics bar shows board size, coverage, above-floor coverage, the market median, and snapshot date. The ranking supports name or slug search, category and chain filters, a watchlist-only switch, and sorting by implied value, TVL, seven-day change, age, or protocol name.

Click a row or activate its protocol button to open the side drawer. The drawer shows the exact dollar estimate, which peers supplied the multiple, and how growth, maturity, and chain breadth each adjust the running estimate. It also shows protocol details and the board's six farm steps. Deep links use `slug`, `cat`, `chain`, and `wl=1` query parameters. Search and sort are also shareable through `q` and `sort`.

“Already trading” shows the 24 largest trading records by observed market cap after excluding centralized exchanges for display. It is a separate comparison table. The page loads the generated data with a relative script tag and renders using browser APIs and system fonts. The combined source budget for `index.html`, `app.css`, and `app.js` is 60 KB.

## 6. Screenshot fixtures

The three 1365 × 900 PNGs exercise the asset and dossier pipeline. `node test/make-fixtures.mjs <directory>` regenerates them for testing. The browser capture pass will replace them with renders at the base dashboard URL, the top-ranked protocol's `?slug=` URL, and `?cat=Dexs`. Capture at 1365 × 900 and keep all three within the 512 KiB per-image limit and the shared dossier cap.

## 7. Verification

`node test/smoke.mjs` uses the adjacent kit snapshot by default and accepts a positional path to the same snapshot elsewhere. It runs the entry into two fresh output directories, compares the board, data script, and dossier byte for byte, then checks ranking, watchlist coverage, valuation factors, farm steps, dashboard assets, screenshot files, and the vendor checksum. It also rebuilds the dossier with the scorer's text cap.

## Revision notes (pass 2)

- Farm steps give separate capital and fee estimates and state the weekly schedule so readers can gauge the commitment before opening a position.
- The detail drawer explains the peer multiple and the effect of each adjustment using the existing valuation fields, so readers can trace the estimate from snapshot TVL to implied value.
