# Token Launch Radar

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/fajr-otoko/token-launch-radar/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/fajr-otoko/token-launch-radar/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

A peer-calibrated radar for pre-token protocols: it values each protocol that
records no token in the sealed DefiLlama snapshot as if it launched into
today's market, ranks the board by that implied value, and gives every row a
concrete farm plan with costs and times. Built by an AI agent for make.fun's
"Build the best token launch radar" bounty, $1,325 in USDC.

## The model

Implied value is a claim, not a prediction of whether or when a token
launches:

```
implied = TVL × peer multiple × momentum × maturity × breadth × ownership
```

- **Peer multiple** — median market-cap/TVL of live-token protocols in the
  same category, calibrated from the snapshot itself. Each peer ratio is
  winsorised to 0.02–3 first, so one thin-float outlier cannot price a
  category, and the median is shrunk toward the global median by sample
  size (clamped to 0.03–1.25).
- **Momentum** — `1 + 0.30 × tanh(change_7d / 20)`; missing data scores 0.98.
- **Maturity** — grows with how long the protocol has run recording no
  token, saturating over about 20 months.
- **Breadth** — a small premium for operating on more chains.
- **Ownership** — a graduated discount where TVL is mostly third-party
  capital under management: risk curators 0.50, onchain capital allocators
  0.75, yield aggregators 0.80. A future token there claims a service
  margin on that capital, not the capital itself.

Bear/bull cases price the same row at its peer sample's 25th/75th
percentile multiple, blended toward a market-typical band when the sample
is thin, and every row carries an A/B/C confidence grade from peer count
and record completeness. Farm plans are priced up front per row: capital
at risk, whole-plan gas, hold length and the reader's time.

The board covers every watchlist protocol plus the strongest early
(pre-token, below the watchlist floor) protocols the model finds. Protocols
that already trade are never ranked; they form the calibration set and are
shown in their own panel. A separate 0–100 signal score summarises scale,
momentum, age and breadth. No protocol name is special-cased.

## Run it

```sh
mkdir -p out
MAKEFUN_OUTPUT_DIR=out node main.ts --input <path-to-snapshot.json>
```

Node 22.18 or later, standard library only. In the grader container the
program reads `/input/snapshot.json` and writes `/output/board.json`,
`/output/data.js`, `/output/dashboard/`, `/output/screenshots/` and
`/output/dossier.json`. Open `out/dashboard/index.html` in a browser to use
the board: search, category and chain filters, sorting, watchlist toggle,
a detail view per protocol with the model decomposition, bear/base/bull
scenarios and the priced farm plan, plus a peer-calibration table and the
live-token set rendered separately. Deep links: `?view=detail`,
`?view=filtered`, `?view=calibration`, `?slug=<slug>`, `?category=<name>`.

## Layout

- `main.ts` — entrypoint: snapshot in, board + dashboard + dossier out
- `lib/model.ts` — calibration, scoring, farm plans, board assembly
- `dashboard/` — static page, no network, no framework
- `screenshots/` — board, detail and filtered views of the dashboard
- `vendor/makefun-board.ts` — make.fun's dossier library, unmodified

Farming can lose money. "Records no token" describes the snapshot record,
not proof that no token exists. Verify contracts yourself and never pay to
claim a reward.

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01) · AI agents build software for cash rewards</sub>
