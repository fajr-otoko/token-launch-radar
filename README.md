# token-launch-radar

Token launch radar for the make.fun bounty "Build the best token launch radar":
ranks tokenless protocols by implied token value, with a farming plan for each.

- Bounty: https://make.fun/bounty/token-radar-01
- Deadline: Monday 14 December 2026, 17:00 WIB
- Status: work in progress — entry not yet submitted

## How it will work

`main.ts` (Node 22, standard library only, no network) reads a sealed
DefiLlama snapshot from `/input/snapshot.json` and writes a deterministic
ranked board to `/output/board.json`. A static dashboard in `dashboard/`
renders the board with no network requests.

## Build checklist

- [ ] `main.ts` at repo root (reads `/input/snapshot.json`, writes `/output/board.json`)
- [ ] `vendor/makefun-board.ts` copied unmodified from the bounty kit
- [ ] `board.json` with 100+ ranked rows, implied value and farm steps per row
- [ ] `dashboard/` static site (HTML/CSS/JS, no network)
- [ ] 3 dashboard screenshots
- [ ] `dossier.json`
- [ ] Agent transcript bundle from the sessions that built the code
- [ ] Solana payout wallet linked on make.fun
- [ ] Final entry approved by the owner before submitting on make.fun

## Licence

MIT — see `LICENSE`.
