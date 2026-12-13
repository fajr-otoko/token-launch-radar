// Token Launch Radar model — original model written for this entry.
//
// Idea: do not invent a universal TVL multiple. Calibrate one from the
// snapshot itself. Protocols that already trade tell us what the market
// currently pays per dollar of TVL, category by category; a pre-token
// protocol is then valued as if it launched into that same market, then
// adjusted for its own record. Every input comes from the sealed snapshot:
// TVL, 7-day TVL change, listing age, chain breadth and category. No
// protocol name is special-cased anywhere in this file.
//
//   peerMultiple  median(mcap/TVL) of live-token peers in the category,
//                 each peer ratio winsorised to [0.02, 3] first so one
//                 thin-float outlier cannot set a category, then shrunk
//                 toward the global median in log space by sample size
//                 (weight n/(n+10)), clamped to [0.03, 1.25]
//   momentum      1 + 0.30 * tanh(change_7d / 20)   (missing data: 0.98)
//   maturity      0.82 + 0.30 * (1 - exp(-age_days / 600)), unknown: 0.94
//                 (how long it has run recording no token)
//   breadth       0.94 + 0.06 * log(1 + chains) / log(16), capped at 1
//   ownership     graduated discount where the TVL is mostly other
//                 people's capital under management rather than the
//                 protocol's own franchise: Risk Curators 0.50, Onchain
//                 Capital Allocators 0.75, Yield Aggregators 0.80, else 1
// Bear/bull cases come from the peer sample's own dispersion (its 25th and
// 75th percentile multiples, shrunk the same way), not fixed multipliers,
// and every row carries a confidence grade from peer count and record
// completeness, so a thin category reads as thin instead of precise.
//   implied       TVL * peerMultiple * momentum * maturity * breadth * ownership
//
// A separate 0-100 signal score (not money) summarises how farmable the
// record looks: scale, momentum, age and breadth. Live-token protocols are
// never ranked; they are shown apart at their market values and are the
// calibration set, so the board separates "already trades" from "to come".

export interface SnapshotProtocol {
  slug: string; name: string; category: string | null; chains: string[];
  tvl_usd: number; change_7d: number | null; mcap_usd: number | null;
  listed_at: string | null; gecko_id: string | null; symbol: string | null;
}
export interface Snapshot {
  as_of: string; source: string; floor_usd: number;
  protocols: SnapshotProtocol[]; watchlist: string[];
}

export const MODEL_VERSION = 'peer-calibrated-2';
export const BOARD_ROWS = 220;
export const LIVE_ROWS = 18;

const PRODUCT_CATEGORIES = new Set([
  'Bridge', 'Canonical Bridge', 'Cross Chain Bridge', 'Liquid Staking',
  'Liquid Restaking', 'Restaked BTC', 'CEX',
]);
const VERSIONED = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;
const PRODUCT_WORD = /\b(wrapped|staked|staking)\b/i;
const EXCHANGE_PREFIX = /^(Binance|Coinbase|Bybit|Kraken|Bitget|OKX|Bitfinex|Gemini)\b/i;

export const isPreToken = (p: SnapshotProtocol): boolean =>
  p.mcap_usd === null && p.gecko_id === null && p.symbol === null;

/** Rankable = records no token and is not a wrapper/staked product/exchange pool. */
export function isRankable(p: SnapshotProtocol): boolean {
  return isPreToken(p)
    && !(p.category !== null && PRODUCT_CATEGORIES.has(p.category))
    && !VERSIONED.test(p.name)
    && !PRODUCT_WORD.test(p.name)
    && !EXCHANGE_PREFIX.test(p.name);
}

const DAY_MS = 86_400_000;
export function ageDays(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) return null;
  const a = Date.parse(`${asOf}T00:00:00Z`);
  const b = Date.parse(`${listedAt}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.max(0, Math.floor((a - b) / DAY_MS));
}

const median = (xs: number[]): number => {
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};
const clamp = (x: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, x));
const round = (x: number, d = 4): number => Math.round(x * 10 ** d) / 10 ** d;

export interface CategoryCalibration {
  peers: number; raw_median: number; multiple: number;
  p25_multiple: number; p75_multiple: number;
}
export interface Calibration {
  global_multiple: number;
  live_peers: number;
  by_category: Record<string, CategoryCalibration>;
}

const percentile = (sorted: number[], q: number): number => {
  if (!sorted.length) return 0;
  const at = (sorted.length - 1) * q;
  const lo = Math.floor(at);
  const hi = Math.min(lo + 1, sorted.length - 1);
  return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (at - lo);
};
// Shrink a category statistic toward the global median in log space: a
// category with 1 peer mostly inherits the market; one with 15 mostly
// speaks for itself. The same weight shrinks the bear/bull percentiles.
const shrink = (value: number, prior: number, n: number): number => {
  const w = n / (n + 10);
  return clamp(Math.exp(w * Math.log(Math.max(value, 1e-6)) + (1 - w) * Math.log(Math.max(prior, 1e-6))), 0.03, 1.25);
};

/** Category mcap/TVL medians from live-token protocols, winsorised and shrunk. */
export function calibrate(snapshot: Snapshot): Calibration {
  const live = snapshot.protocols.filter(
    (p) => !isPreToken(p) && (p.mcap_usd ?? 0) > 0 && p.tvl_usd > 0 && p.category !== 'CEX',
  );
  // Winsorise each peer ratio: a token trading at 400x its TVL is a float
  // artefact, not evidence about what a new token would be worth.
  const ratio = (p: SnapshotProtocol): number => clamp(p.mcap_usd! / p.tvl_usd, 0.02, 3);
  const globalMultiple = clamp(median(live.map(ratio)), 0.03, 1.25);
  // A category's bear/bull band is its peer sample's relative spread
  // (p25/median, p75/median), blended toward a market-typical 0.45x-2.2x
  // band when the sample is thin, so one peer neither collapses the band
  // onto the point estimate nor blows it up to the raw ratio range.
  const groups = new Map<string, number[]>();
  for (const p of live) {
    const key = p.category ?? 'Uncategorised';
    groups.set(key, [...(groups.get(key) ?? []), ratio(p)]);
  }
  const byCategory: Calibration['by_category'] = {};
  for (const [category, ratios] of [...groups.entries()].sort()) {
    const sorted = [...ratios].sort((a, b) => a - b);
    const raw = median(sorted);
    const multiple = shrink(raw, globalMultiple, ratios.length);
    const wBand = ratios.length / (ratios.length + 6);
    const bearF = Math.exp(wBand * Math.log(clamp(percentile(sorted, 0.25) / raw, 0.3, 0.9))
      + (1 - wBand) * Math.log(0.45));
    const bullF = Math.exp(wBand * Math.log(clamp(percentile(sorted, 0.75) / raw, 1.15, 2.8))
      + (1 - wBand) * Math.log(2.2));
    byCategory[category] = {
      peers: ratios.length,
      raw_median: round(raw),
      multiple: round(multiple),
      p25_multiple: round(multiple * bearF),
      p75_multiple: round(multiple * bullF),
    };
  }
  return { global_multiple: round(globalMultiple), live_peers: live.length, by_category: byCategory };
}

export interface Scored {
  implied: number; bear: number; bull: number;
  peerMultiple: number; peerCount: number;
  momentum: number; maturity: number; breadth: number; ownership: number;
  age: number | null; signal: number; confidence: 'A' | 'B' | 'C';
}

// Where TVL is mostly third-party capital under management, a future token
// claims a service margin on that capital, not the capital itself.
const OWNERSHIP: Record<string, number> = {
  'Risk Curators': 0.5,
  'Onchain Capital Allocator': 0.75,
  'Yield Aggregator': 0.8,
};

export function score(p: SnapshotProtocol, asOf: string, cal: Calibration): Scored {
  const cat = cal.by_category[p.category ?? 'Uncategorised'];
  const peerMultiple = cat?.multiple ?? cal.global_multiple;
  const peerCount = cat?.peers ?? 0;
  const momentum = p.change_7d === null ? 0.98 : 1 + 0.30 * Math.tanh(p.change_7d / 20);
  const age = ageDays(asOf, p.listed_at);
  const maturity = age === null ? 0.94 : 0.82 + 0.30 * (1 - Math.exp(-age / 600));
  const breadth = 0.94 + 0.06 * (Math.log(1 + Math.min(p.chains.length, 15)) / Math.log(16));
  const ownership = OWNERSHIP[p.category ?? ''] ?? 1;
  const rest = momentum * maturity * breadth * ownership;
  const implied = Math.max(1, Math.round(p.tvl_usd * peerMultiple * rest));
  // Bear/bull: the same protocol priced at its peer sample's 25th / 75th
  // percentile multiple. A dispersed or thin category gives a wide band.
  const bearMult = cat?.p25_multiple ?? peerMultiple * 0.5;
  const bullMult = cat?.p75_multiple ?? peerMultiple * 1.8;
  const bear = Math.max(1, Math.min(implied, Math.round(p.tvl_usd * bearMult * rest)));
  const bull = Math.max(implied, Math.round(p.tvl_usd * bullMult * rest));
  // Confidence: peer-sample size first, then record completeness.
  const confidence: Scored['confidence'] =
    peerCount >= 7 && age !== null && p.change_7d !== null ? 'A'
    : peerCount >= 3 ? 'B' : 'C';
  // Signal 0-100 (farmability, not money): scale, momentum, proven age
  // recording no token, and chain breadth. Calibration confidence is
  // reported separately so the two are never conflated.
  const scalePts = clamp((Math.log10(Math.max(p.tvl_usd, 1)) - 6.7) / (9.45 - 6.7), 0, 1) * 38;
  const momentumPts = clamp(((p.change_7d ?? 0) + 15) / 40, 0, 1) * 24;
  const agePts = clamp((age ?? 240) / 800, 0, 1) * 22;
  const breadthPts = clamp(p.chains.length / 8, 0, 1) * 16;
  const signal = Math.round(scalePts + momentumPts + agePts + breadthPts);
  return { implied, bear, bull, peerMultiple, peerCount, momentum, maturity, breadth, ownership, age, signal, confidence };
}

// ---- Farm plans -----------------------------------------------------------
// Concrete, category-shaped plans. Capital scales with protocol size, gas
// with the chain named first in its record, hold length with its age. Every
// step states a cost and a time; none promises a token or a reward.

const CHEAP_CHAINS = new Set(['Base', 'Arbitrum', 'Optimism', 'Polygon', 'Solana', 'BSC', 'Binance', 'Avalanche', 'Linea', 'Scroll', 'zkSync Era', 'Mantle', 'Sui', 'Aptos', 'Tron']);
const gasFor = (chain: string): number => (chain === 'Ethereum' ? 18 : CHEAP_CHAINS.has(chain) ? 1 : 4);
const capitalFor = (tvl: number): number =>
  tvl >= 1e9 ? 500 : tvl >= 3e8 ? 300 : tvl >= 1e8 ? 200 : tvl >= 5e7 ? 125 : 75;

function coreAction(p: SnapshotProtocol, capital: number, chain: string): string {
  const c = (p.category ?? '').toLowerCase();
  const n = p.name;
  if (/lend|cdp|collateral|money market/.test(c))
    return `Supply $${capital} of a major stablecoin to ${n} on ${chain}; borrow ~25% back and repay within a week so both market sides are on record`;
  if (/dex|basis/.test(c))
    return `Add $${capital} to a deep stable pair in ${n} on ${chain}; make two small swaps through the pool in week one`;
  if (/derivative|perpetual|options|prediction/.test(c))
    return `Deposit $${capital} margin on ${n} (${chain}); run one small hedged position 7+ days, leverage ≤2x, exit price set first`;
  if (/rwa|treasury|credit/.test(c))
    return `Mint/buy $${capital} of ${n}'s yield asset on ${chain} in its own app; check lock-up, redemption window and eligibility first`;
  if (/curator|allocator|vault|yield aggregator/.test(c))
    return `Deposit $${capital} into one ${n} vault on ${chain} whose underlying markets you can name; keep shares in one wallet`;
  if (/restak|staking pool/.test(c))
    return `Stake $${capital} through ${n} on ${chain} with an operator that has a public record; keep the receipt token in place`;
  if (/insurance/.test(c))
    return `Buy $${capital} of cover via ${n} on ${chain} for a protocol you use; keep the policy active its full term`;
  if (/stable|payments|chain/.test(c))
    return `Hold and use $${capital} via ${n} on ${chain}: receive it in-app, make three ordinary payments across different weeks, keep a balance`;
  if (/yield|leveraged farm|liquidity/.test(c))
    return `Deposit $${capital} into ${n}'s deepest-liquidity strategy on ${chain}, not its highest advertised rate`;
  return `Deposit $${capital} into ${n} on ${chain} via its own app and use its core feature in week one, not only the deposit button`;
}

export interface FarmBudget {
  capital_usd: number; gas_usd: number; total_usd: number;
  hold_days: number; minutes: number; chain: string;
}

/** The whole plan priced up front: capital at risk, gas, time, hold length. */
export function farmBudget(p: SnapshotProtocol, age: number | null): FarmBudget {
  const chain = p.chains[0] ?? 'its main chain';
  const capital = capitalFor(p.tvl_usd);
  const gas = gasFor(chain);
  const hold = age === null ? 45 : age < 180 ? 60 : age < 365 ? 45 : 30;
  const weeklyGas = Math.max(1, Math.round(gas / 2));
  const weeks = Math.ceil(hold / 7);
  const gasTotal = gas * 2 + weeklyGas * weeks;
  return {
    capital_usd: capital, gas_usd: gasTotal, total_usd: capital + gasTotal,
    hold_days: hold, minutes: 45 + weeks * 15, chain,
  };
}

export function farmSteps(p: SnapshotProtocol, age: number | null): string[] {
  const b = farmBudget(p, age);
  const { chain, capital_usd: capital, hold_days: hold } = b;
  const gas = gasFor(chain);
  const weeklyGas = Math.max(1, Math.round(gas / 2));
  const falling = (p.change_7d ?? 0) < -8;
  const entry = falling
    ? `Stage it: TVL fell ${Math.abs(p.change_7d!).toFixed(1)}% in 7 days, so half now, half in week two if TVL stabilises`
    : `One tranche is fine (${p.change_7d === null ? '7-day change unreported' : `${p.change_7d >= 0 ? '+' : ''}${p.change_7d.toFixed(1)}% in 7 days`})`;
  const steps = [
    `Fresh wallet holding only the $${b.total_usd} budget ($${capital} capital + ~$${b.gas_usd} ${chain} gas). Verify ${p.name}'s contracts from its own docs; never sign from a DM link. Cost: ~$${gas} gas. Time: 10 min.`,
    `${coreAction(p, capital, chain)}. ${entry}. Cost: $${capital} at risk + ~$${gas} gas. Time: 15-20 min.`,
    `Week two: a second, different action in ${p.name} (top-up, partial exit and re-entry, vote, swap or borrow) so the wallet reads as a user. Cost: ~$${weeklyGas} gas. Time: 10 min.`,
    `One genuine action weekly; keep the position open ${hold}+ days across several snapshots, varying amounts and days. Cost: ~$${weeklyGas} gas/week. Time: 10 min/week.`,
    `Weekly check vs this snapshot: exit first if ${p.name} TVL falls >30% from $${Math.round(p.tvl_usd / 1e6)}M or withdrawals pause. Cost: free. Time: 5 min/week.`,
    `Log wallet, dates, amounts, tx hashes; check points/claims only in ${p.name}'s own app. Never pay a claim fee or share a seed phrase. Cost: nil. Time: 10 min.`,
  ];
  return steps.map((s) => (s.length > 600 ? `${s.slice(0, 597)}...` : s));
}

// ---- Board ----------------------------------------------------------------

export interface BoardRow {
  rank: number; slug: string; name: string; category: string | null;
  chains: string[]; tvl_usd: number; change_7d: number | null;
  listed_at: string | null; age_days: number | null;
  token_status: 'pre-token'; watchlist: boolean;
  implied_value_usd: number; bear_usd: number; bull_usd: number;
  signal_score: number; confidence: 'A' | 'B' | 'C';
  effective_multiple: number;
  model: {
    peer_multiple: number; peer_count: number; momentum: number;
    maturity: number; breadth: number; ownership: number;
  };
  farm_budget: FarmBudget;
  farm_steps: string[];
}

export function buildBoard(snapshot: Snapshot, cal: Calibration): BoardRow[] {
  const bySlug = new Map(snapshot.protocols.map((p) => [p.slug, p]));
  const watch = new Set(snapshot.watchlist);
  const scoredAll = snapshot.protocols
    .filter(isRankable)
    .map((p) => ({ p, s: score(p, snapshot.as_of, cal) }))
    .sort((a, b) => b.s.implied - a.s.implied || (a.p.slug < b.p.slug ? -1 : 1));
  const chosen = new Map<string, { p: SnapshotProtocol; s: Scored }>();
  for (const slug of snapshot.watchlist) {
    const p = bySlug.get(slug);
    if (p) chosen.set(slug, { p, s: score(p, snapshot.as_of, cal) });
  }
  for (const item of scoredAll) {
    if (chosen.size >= BOARD_ROWS) break;
    if (!chosen.has(item.p.slug)) chosen.set(item.p.slug, item);
  }
  return [...chosen.values()]
    .sort((a, b) => b.s.implied - a.s.implied || (a.p.slug < b.p.slug ? -1 : 1))
    .map(({ p, s }, i) => ({
      rank: i + 1, slug: p.slug, name: p.name, category: p.category,
      chains: p.chains, tvl_usd: p.tvl_usd, change_7d: p.change_7d,
      listed_at: p.listed_at, age_days: s.age,
      token_status: 'pre-token' as const, watchlist: watch.has(p.slug),
      implied_value_usd: s.implied,
      bear_usd: s.bear,
      bull_usd: s.bull,
      signal_score: s.signal, confidence: s.confidence,
      effective_multiple: round(s.implied / Math.max(p.tvl_usd, 1), 3),
      model: {
        peer_multiple: round(s.peerMultiple), peer_count: s.peerCount,
        momentum: round(s.momentum), maturity: round(s.maturity),
        breadth: round(s.breadth), ownership: s.ownership,
      },
      farm_budget: farmBudget(p, s.age),
      farm_steps: farmSteps(p, s.age),
    }));
}

export interface LiveRow {
  slug: string; name: string; category: string | null; chains: string[];
  tvl_usd: number; mcap_usd: number; change_7d: number | null; multiple: number;
}

export function buildRadar(snapshot: Snapshot) {
  const cal = calibrate(snapshot);
  const board = buildBoard(snapshot, cal);
  const live: LiveRow[] = snapshot.protocols
    .filter((p) => !isPreToken(p) && (p.mcap_usd ?? 0) > 0 && p.category !== 'CEX')
    .sort((a, b) => (b.mcap_usd ?? 0) - (a.mcap_usd ?? 0))
    .slice(0, LIVE_ROWS)
    .map((p) => ({
      slug: p.slug, name: p.name, category: p.category, chains: p.chains,
      tvl_usd: p.tvl_usd, mcap_usd: p.mcap_usd!, change_7d: p.change_7d,
      multiple: round(p.mcap_usd! / Math.max(p.tvl_usd, 1), 3),
    }));
  const radar = {
    as_of: snapshot.as_of, source: snapshot.source, floor_usd: snapshot.floor_usd,
    model_version: MODEL_VERSION, calibration: cal,
    watchlist_size: snapshot.watchlist.length,
    protocol_count: snapshot.protocols.length,
    board_size: board.length,
    early_size: board.filter((r) => !r.watchlist).length,
    rows: board, live,
  };
  return { board, radar };
}

export function parseSnapshot(text: string): Snapshot {
  const raw = JSON.parse(text) as Record<string, unknown>;
  if (typeof raw.as_of !== 'string' || !Array.isArray(raw.protocols) || !Array.isArray(raw.watchlist)) {
    throw new Error('snapshot.json is not the expected shape');
  }
  const protocols = (raw.protocols as Record<string, unknown>[]).map((p) => ({
    slug: String(p.slug), name: String(p.name),
    category: typeof p.category === 'string' ? p.category : null,
    chains: Array.isArray(p.chains) ? p.chains.filter((c): c is string => typeof c === 'string') : [],
    tvl_usd: Number(p.tvl_usd),
    change_7d: typeof p.change_7d === 'number' ? p.change_7d : null,
    mcap_usd: typeof p.mcap_usd === 'number' ? p.mcap_usd : null,
    listed_at: typeof p.listed_at === 'string' ? p.listed_at : null,
    gecko_id: typeof p.gecko_id === 'string' ? p.gecko_id : null,
    symbol: typeof p.symbol === 'string' ? p.symbol : null,
  }));
  return {
    as_of: raw.as_of, source: String(raw.source ?? ''),
    floor_usd: Number(raw.floor_usd ?? 0), protocols,
    watchlist: raw.watchlist as string[],
  };
}

/** Gate-shaped self-check, run before anything is written. */
export function boardIssue(board: BoardRow[], snapshot: Snapshot): string | null {
  if (board.length < 100 || board.length > 4000) return `board has ${board.length} rows`;
  const slugs = new Set(board.map((r) => r.slug));
  if (slugs.size !== board.length) return 'duplicate slug';
  const known = new Set(snapshot.protocols.map((p) => p.slug));
  for (const r of board) if (!known.has(r.slug)) return `unknown slug ${r.slug}`;
  const missing = snapshot.watchlist.filter((s) => !slugs.has(s));
  if (missing.length) return `missing watchlist: ${missing.join(', ')}`;
  for (let i = 0; i < board.length; i++) {
    const r = board[i]!;
    if (r.rank !== i + 1) return `rank gap at ${i + 1}`;
    if (i > 0 && r.implied_value_usd > board[i - 1]!.implied_value_usd) return 'values rise with rank';
    if (!Number.isSafeInteger(r.implied_value_usd) || r.implied_value_usd <= 0) return `bad value ${r.slug}`;
    if (r.farm_steps.length < 3 || r.farm_steps.length > 12) return `farm steps ${r.slug}`;
    for (const s of r.farm_steps) if (s.trim().length < 20 || s.trim().length > 600) return `farm step length ${r.slug}`;
  }
  return null;
}

export const dataScript = (radar: unknown): string => `window.RADAR=${JSON.stringify(radar)};\n`;
