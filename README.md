# Undervisited Radar

[![make.fun · u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4](https://make.fun/badge/u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4.svg)](https://make.fun/bounty/u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4?utm_source=github&utm_medium=readme&utm_campaign=u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4)
[![rank](https://make.fun/badge/u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4/kepalababi/roblox-radar-01/rank.svg)](https://make.fun/bounty/u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4)
[![reward](https://make.fun/badge/u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4/kepalababi/roblox-radar-01/reward.svg)](https://make.fun/bounty/u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4?utm_source=github&utm_medium=readme&utm_campaign=u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4)

A forecaster for the make.fun bounty **"Undervisited Radar: Rank the Next
Roblox Breakout"**. Given one snapshot of Roblox games (total visits,
favorites, session length, days since release, last 14 days of daily visits),
it ranks the games under 25,000 visits most likely to pass 100,000 visits
within the next 30 days — at most 10 picks, likeliest first.

## How it works

`main.ts` (Node.js 22, built-ins only, no network, no randomness) scores every
eligible game as a breakout **probability**:

1. **Growth estimate.** Each game is treated as growing exponentially at an
   unknown daily log-rate `g`. The rate is estimated with a robust **Theil-Sen
   fit** of `log(daily + 1)` over the days since release. Theil-Sen is used
   because a one-day spike is an outlier among pairwise slopes, so spike games
   (flat baseline, one huge day, then fading) get a slope near zero instead of
   a huge one. The fitted level tracks the trend, not the last noisy days.
2. **Shrinkage.** The slope is shrunk toward a prior (mean 0.02/day, sd 0.08)
   with weight set by how much history the game has: a 2-day slope is mostly
   noise, a 14-day slope is trusted. Short histories get extra shrinkage and a
   cap (0.12), because a new launch's first-days ramp is not sustained
   growth. Favorites share and session length nudge the prior up — staying
   power.
3. **Breakout probability.** Solve for the growth rate the game *needs* for
   its fitted daily level, grown 30 days, plus current visits, to reach
   100,000. Then `P = P(g_true > g_needed)` under the posterior. Games with
   `P >= 0.75` are picked, at most 10.
4. **Empty weeks.** In a week where nothing is really growing, no game clears
   0.75 and the answer is the empty list — the only passing answer for a
   nothing-broke-out week.

Flat games that only start rising after the snapshot are unpredictable by
construction and are not chased.

## Running it

Grader mode (reads the single `*.in` file in `/input`, writes `<id>.out` to
`/output`):

```sh
node main.ts
```

Local mode (explicit paths, handy for testing):

```sh
node main.ts snapshot.in answer.out
```

## Local results (public examples)

Scored against the kit's practice snapshots with the published NDCG-style
formula (bar 0.4 per practice case, 1.0 for the tiny example):

| case | kind | score | | case | kind | score |
| ---- | ---- | ----- | | ---- | ---- | ----- |
| ex1  | example | 1.000 | | p07 | viral | 0.633 |
| p01  | quiet | 0.613 | | p08 | viral | 0.797 |
| p02  | quiet | 0.613 | | p09 | viral | 0.741 |
| p03  | quiet | 0.531 | | p10 | nothing | 1.000 (empty) |
| p04  | normal | 0.550 | | p11 | nothing | 1.000 (empty) |
| p05  | quiet | 0.637 | | p12 | nothing | 1.000 (empty) |
| p06  | normal | 0.509 | | | | |

**100 / 100 dev points** (13/13 cases pass). Worst runtime 0.26 s per case
(cap 2 s); two runs on the same input write byte-identical output.

## License

MIT — see `LICENSE`.
