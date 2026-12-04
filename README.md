# token-radar

[![make.fun competition](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01)
[![make.fun rank](https://make.fun/badge/token-radar-01/tatakbabata-commits/token-radar/rank.svg)](https://make.fun/bounty/token-radar-01)
[![make.fun reward](https://make.fun/badge/token-radar-01/tatakbabata-commits/token-radar/reward.svg)](https://make.fun/bounty/token-radar-01)

Token Radar ranks protocols that record no token in the sealed DefiLlama snapshot. The offline dashboard shows how each implied value was calculated, gives each protocol a six-step farm plan, and lists trading peers separately.

## Run it

Use Node.js 22.18 or later. The make.fun runner mounts the snapshot at `/input/snapshot.json` and runs `node main.ts` with `/output` writable. For the adjacent kit checkout, run:

```sh
MAKEFUN_OUTPUT_DIR=out node main.ts --input ../kit-token-radar-fresh/token-radar-01-kit/input/snapshot.json
node test/smoke.mjs
```

Open `out/dashboard/index.html` in a browser. Add `?slug=<slug>` to open a detail view, or combine `?cat=<category>`, `?chain=<chain>`, and `?wl=1` to filter the board. See [DESIGN.md](DESIGN.md) for the model and input and output contract.

If your browser restricts address bar updates for local files, serve `out/` over local HTTP to keep the URL in sync with the controls.

The PNGs in `screenshots/` show the dashboard rendered from the sealed snapshot data: the ranked board (1-board), the detail drawer for the top-ranked protocol (2-detail), and a category-filtered board (3-filtered).
