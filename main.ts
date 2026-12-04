// Undervisited Radar: rank the Roblox games most likely to pass 100,000 visits
// within 30 days after the snapshot.
//
// Method (calibrated on the 12 public practice snapshots):
//   Every eligible game (visits < 25,000) is treated as growing exponentially at
//   an unknown daily log-rate g.  From the snapshot we estimate g with a robust
//   Theil-Sen fit of log(daily + 1) over the days since release, then shrink that
//   estimate toward a prior (mean 0.02, sd 0.08) with weight set by how many days
//   of history the game has: a 2-day slope is mostly noise, a 14-day slope is
//   trusted.  Favorites share and session length nudge the prior up (staying
//   power), and short histories get their slope shrunk further plus a cap,
//   because a new launch's first-days ramp is not sustained growth.
//   The game breaks out when its fitted current daily level, grown at rate g for
//   30 days, plus its current visits, reaches 100,000.  We solve for the growth
//   rate the game *needs* and score P(g_true > g_needed) under the posterior.
//   Games with P >= 0.75 are picked, likeliest first, at most 10.  In a week
//   where nothing is really growing, no game clears 0.75 and the answer is the
//   empty list (which is the only passing answer for such a week).
//
//   One-day spikes are neutralised by the Theil-Sen fit (a spike day is an
//   outlier among the pairwise slopes) and by the fitted level, which tracks the
//   trend instead of the last noisy days.  Flat games that only start rising
//   after the snapshot are unpredictable by construction and are not chased.
//
// Deterministic: no randomness, no network, no clock.  Node.js 22, built-ins only.

import * as fs from "node:fs";
import * as path from "node:path";

// ---- calibrated constants (fitted on the 12 practice snapshots) ----
const PRIOR_MU = 0.02; // prior mean daily log-growth for a typical game
const PRIOR_SD = 0.08; // prior sd of that growth rate
const SE_FLOOR = 0.04; // irreducible uncertainty of the future growth rate
const SIG_LOG = 0.4; // day-to-day log noise used for the slope standard error
const FAV_C = 0.5; // prior shift per unit favorites share above 0.05
const SESS_C = 0.004; // prior shift per session minute above 13
const SHRINK_K = 2; // extra shrinkage of slopes from < 8 days of history
const YOUNG_CAP = 0.12; // cap on posterior growth for games with <= 4 days
const PICK_P = 0.75; // minimum breakout probability to pick a game
const MAX_PICKS = 10;
const ELIGIBLE_MAX = 25000;
const BREAKOUT_AT = 100000;
const HORIZON_DAYS = 30;
const G_CAP = 0.3;

type Game = {
  id: string;
  visits: number;
  favorites: number;
  avg_session_min: number;
  days_since_release: number;
  daily_visits: number[];
};

// Abramowitz & Stegun 7.1.26 (max error 1.5e-7) — Node has no Math.erf.
function erf(x: number): number {
  const sign = x < 0 ? -1 : 1;
  const ax = Math.abs(x);
  const t = 1 / (1 + 0.3275911 * ax);
  const y =
    1 -
    (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t +
      0.254829592) *
      t *
      Math.exp(-ax * ax);
  return sign * y;
}

function normCdf(x: number): number {
  return 0.5 * (1 + erf(x / Math.SQRT2));
}

// Sum of daily visits over `days` days if the daily level grows at log-rate g.
function geoSumFactor(g: number, days: number): number {
  if (Math.abs(g) < 1e-9) return days;
  return (Math.exp(g) * (Math.exp(g * days) - 1)) / (Math.exp(g) - 1);
}

// Growth rate g such that level * geoSumFactor(g) == need. Bisection on [-0.2, 0.6].
function growthNeeded(level: number, need: number): number {
  if (level <= 0) return 9.9;
  if (level * HORIZON_DAYS >= need) return -0.2;
  let lo = -0.2;
  let hi = 0.6;
  if (level * geoSumFactor(hi, HORIZON_DAYS) < need) return hi;
  for (let i = 0; i < 50; i++) {
    const mid = (lo + hi) / 2;
    if (level * geoSumFactor(mid, HORIZON_DAYS) < need) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

// Theil-Sen fit of log(v + 1) against day index: median pairwise slope, and the
// median intercept. Returns [slope, intercept].
function theilSenFit(d: number[]): [number, number] {
  const n = d.length;
  const y = d.map((v) => Math.log(v + 1));
  if (n < 2) return [0, y[0] ?? 0];
  const slopes: number[] = [];
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      slopes.push((y[j] - y[i]) / (j - i));
    }
  }
  slopes.sort((a, b) => a - b);
  const s = slopes[Math.floor(slopes.length / 2)];
  const inter = y
    .map((v, i) => v - s * i)
    .sort((a, b) => a - b)[Math.floor(n / 2)];
  return [s, inter];
}

// Breakout probability for one eligible game.
function breakoutProb(g: Game): number {
  const d = g.daily_visits;
  const rel = Math.min(g.days_since_release || d.length, d.length);
  let nz = d.slice(d.length - rel);
  while (nz.length > 1 && nz[0] === 0) nz = nz.slice(1);
  if (nz.length === 0 || Math.max(...nz) <= 0) return 0;
  const fav = g.visits > 0 ? g.favorites / g.visits : 0;
  const qShift = FAV_C * (fav - 0.05) + SESS_C * (g.avg_session_min - 13);
  let level: number;
  let gPost: number;
  let sdPost: number;
  if (nz.length >= 2) {
    const [s, inter] = theilSenFit(nz);
    level = Math.max(Math.exp(inter + s * (nz.length - 1)) - 1, 1);
    // Shrink short-history slopes: a 2-4 day ramp is mostly launch noise.
    const sAdj = nz.length < 8 ? s * (nz.length / (nz.length + SHRINK_K)) : s;
    // Standard error of the slope under fixed log-noise SIG_LOG.
    let ssx = 0;
    const mid = (nz.length - 1) / 2;
    for (let i = 0; i < nz.length; i++) ssx += (i - mid) * (i - mid);
    const se = ssx > 0 ? SIG_LOG / Math.sqrt(ssx) : 9.9;
    const seTot = Math.sqrt(se * se + SE_FLOOR * SE_FLOOR);
    const prec = 1 / (seTot * seTot);
    const prec0 = 1 / (PRIOR_SD * PRIOR_SD);
    gPost = (sAdj * prec + (PRIOR_MU + qShift) * prec0) / (prec + prec0);
    sdPost = Math.sqrt(1 / (prec + prec0));
    if (nz.length <= 4) gPost = Math.min(gPost, YOUNG_CAP);
  } else {
    level = nz[0];
    gPost = PRIOR_MU + qShift;
    sdPost = PRIOR_SD;
  }
  gPost = Math.max(-0.1, Math.min(gPost, G_CAP));
  const gNeed = growthNeeded(level, BREAKOUT_AT - g.visits);
  return 1 - normCdf((gNeed - gPost) / Math.max(sdPost, 1e-6));
}

function rank(snapshot: { games: Game[] }): string[] {
  const scored: [number, string][] = [];
  for (const g of snapshot.games) {
    if (typeof g.visits !== "number" || g.visits >= ELIGIBLE_MAX) continue;
    if (!Array.isArray(g.daily_visits) || g.daily_visits.length === 0) continue;
    const p = breakoutProb({
      id: g.id,
      visits: g.visits,
      favorites: typeof g.favorites === "number" ? g.favorites : 0,
      avg_session_min:
        typeof g.avg_session_min === "number" ? g.avg_session_min : 13,
      days_since_release:
        typeof g.days_since_release === "number"
          ? g.days_since_release
          : g.daily_visits.length,
      daily_visits: g.daily_visits,
    });
    scored.push([p, g.id]);
  }
  scored.sort((a, b) => b[0] - a[0] || (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0));
  const picks: string[] = [];
  for (const [p, id] of scored) {
    if (p >= PICK_P) picks.push(id);
    if (picks.length >= MAX_PICKS) break;
  }
  return picks;
}

function main(): void {
  // Grader mode: read the single *.in file in /input, write <id>.out to /output.
  // Local mode: node main.ts <input-file> [output-file].
  let inFile: string;
  let outFile: string;
  if (process.argv.length >= 3) {
    inFile = process.argv[2];
    outFile =
      process.argv[3] ??
      path.join(process.cwd(), path.basename(inFile).replace(/\.in$/, "") + ".out");
  } else {
    const inDir = "/input";
    const names = fs
      .readdirSync(inDir)
      .filter((n) => n.endsWith(".in"))
      .sort();
    if (names.length === 0) throw new Error("no .in file in /input");
    inFile = path.join(inDir, names[0]);
    fs.mkdirSync("/output", { recursive: true });
    outFile = path.join("/output", names[0].replace(/\.in$/, ".out"));
  }
  const snapshot = JSON.parse(fs.readFileSync(inFile, "utf8"));
  const ranked = rank(snapshot);
  fs.writeFileSync(outFile, JSON.stringify({ ranked }) + "\n", "utf8");
}

main();
