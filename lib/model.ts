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
//                 shrunk toward the global median in log space by sample
//                 size, clamped to [0.02, 2.5]
//   momentum      1 + 0.35 * tanh(change_7d / 25)   (missing data: 0.97)
//   maturity      0.78 + 0.34 * (1 - exp(-age_days / 540)), unknown: 0.92
//   breadth       0.92 + 0.08 * log(1 + chains) / log(16), capped at 1
//   role          0.45 for Risk Curators (a service on other protocols'
//                 vaults, so a standalone token claim is weaker), else 1
//   implied       TVL * peerMultiple * momentum * maturity * breadth * role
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

export const MODEL_VERSION = 'peer-calibrated-1';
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

export interface Calibration {
  global_multiple: number;
  live_peers: number;
  by_category: Record<string, { peers: number; raw_median: number; multiple: number }>;
}

/** Median mcap/TVL per category from live-token protocols, shrunk to the global median. */
export function calibrate(snapshot: Snapshot): Calibration {
  const live = snapshot.protocols.filter(
    (p) => !isPreToken(p) && (p.mcap_usd ?? 0) > 0 && p.tvl_usd > 0 && p.category !== 'CEX',
  );
  const ratio = (p: SnapshotProtocol): number => p.mcap_usd! / p.tvl_usd;
  const globalMultiple = clamp(median(live.map(ratio)), 0.02, 2.5);
  const groups = new Map<string, number[]>();
  for (const p of live) {
    const key = p.category ?? 'Uncategorised';
    groups.set(key, [...(groups.get(key) ?? []), ratio(p)]);
  }
  const byCategory: Calibration['by_category'] = {};
  for (const [category, ratios] of [...groups.entries()].sort()) {
    const raw = median(ratios);
    // Shrinkage in log space: a category with 1 peer mostly inherits the
    // market; one with 15 peers mostly speaks for itself.
    const w = ratios.length / (ratios.length + 8);
    const multiple = clamp(Math.exp(w * Math.log(raw) + (1 - w) * Math.log(globalMultiple)), 0.02, 2.5);
    byCategory[category] = { peers: ratios.length, raw_median: round(raw), multiple: round(multiple) };
  }
  return { global_multiple: round(globalMultiple), live_peers: live.length, by_category: byCategory };
}

export interface Scored {
  implied: number; peerMultiple: number; peerCount: number;
  momentum: number; maturity: number; breadth: number; role: number;
  age: number | null; signal: number;
}

export function score(p: SnapshotProtocol, asOf: string, cal: Calibration): Scored {
  const cat = cal.by_category[p.category ?? 'Uncategorised'];
  const peerMultiple = cat?.multiple ?? cal.global_multiple;
  const peerCount = cat?.peers ?? 0;
  const momentum = p.change_7d === null ? 0.97 : 1 + 0.35 * Math.tanh(p.change_7d / 25);
  const age = ageDays(asOf, p.listed_at);
  const maturity = age === null ? 0.92 : 0.78 + 0.34 * (1 - Math.exp(-age / 540));
  const breadth = 0.92 + 0.08 * (Math.log(1 + Math.min(p.chains.length, 15)) / Math.log(16));
  const role = p.category === 'Risk Curators' ? 0.45 : 1;
  const implied = Math.max(1, Math.round(p.tvl_usd * peerMultiple * momentum * maturity * breadth * role));
  // Signal 0-100: scale (log TVL), momentum, proven age, chain breadth.
  const scalePts = clamp((Math.log10(Math.max(p.tvl_usd, 1)) - 6.7) / (9.7 - 6.7), 0, 1) * 40;
  const momentumPts = clamp(((p.change_7d ?? 0) + 20) / 50, 0, 1) * 25;
  const agePts = clamp((age ?? 180) / 900, 0, 1) * 20;
  const breadthPts = clamp(p.chains.length / 8, 0, 1) * 15;
  const signal = Math.round(scalePts + momentumPts + agePts + breadthPts);
  return { implied, peerMultiple, peerCount, momentum, maturity, breadth, role, age, signal };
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
    return `Supply $${capital} of a major stablecoin to ${n} on ${chain}, then borrow about 25% of it back and repay within a week so both sides of the market are on your record`;
  if (/dex|basis/.test(c))
    return `Add $${capital} to a deep, stable pair in ${n} on ${chain} (stable/stable or stable/major), and make two small swaps through the same pool in the first week`;
  if (/derivative|perpetual|options|prediction/.test(c))
    return `Deposit $${capital} of margin on ${n} (${chain}) and run one small, hedged position for at least seven days; keep leverage at or below 2x and set an exit price before you open it`;
  if (/rwa|treasury|credit/.test(c))
    return `Buy or mint $${capital} of ${n}'s yield-bearing asset on ${chain} through its own app, checking any lock-up, redemption window and eligibility rule before you confirm`;
  if (/curator|allocator|vault|yield aggregator/.test(c))
    return `Deposit $${capital} into one ${n} vault on ${chain} whose underlying markets you can name, and keep the vault shares in the same wallet for the whole hold`;
  if (/restak|staking pool/.test(c))
    return `Stake $${capital} of the eligible asset through ${n} on ${chain}, delegate to an operator with a public record, and keep the receipt token unstaked elsewhere`;
  if (/insurance/.test(c))
    return `Buy $${capital} of cover through ${n} on ${chain} for a protocol you already use, and keep the policy active for its full term`;
  if (/stable|payments|chain/.test(c))
    return `Hold and actively use $${capital} through ${n} on ${chain}: mint or receive it in the app, make three ordinary payments or transfers across different weeks, and keep a balance throughout`;
  if (/yield|leveraged farm|liquidity/.test(c))
    return `Deposit $${capital} into ${n}'s main strategy on ${chain}, choosing the pool with the deepest liquidity rather than the highest advertised rate`;
  return `Deposit $${capital} into ${n} on ${chain} through its own app and use its core feature once in the first week, not only the deposit button`;
}

export function farmSteps(p: SnapshotProtocol, age: number | null): string[] {
  const chain = p.chains[0] ?? 'its main chain';
  const capital = capitalFor(p.tvl_usd);
  const gas = gasFor(chain);
  const hold = age === null ? 45 : age < 180 ? 60 : age < 365 ? 45 : 30;
  const weeklyGas = Math.max(1, Math.round(gas / 2));
  const steps = [
    `Start with a fresh wallet holding only the $${capital} farming budget plus gas, verify ${p.name}'s contract addresses from its own docs, and never sign from a link sent by DM. Cost: about $${gas} of ${chain} gas to fund and approve. Time: 10 minutes.`,
    `${coreAction(p, capital, chain)}. Cost: $${capital} of capital at risk plus about $${gas} of gas. Time: 15-20 minutes to set up.`,
    `In week two, do a second, different action in ${p.name} (a top-up, withdrawal and re-deposit, vote, swap or borrow) so the wallet does not look like a one-transaction snapshot. Cost: about $${weeklyGas} of gas. Time: 10 minutes.`,
    `Repeat one genuine action every week and keep the position open at least ${hold} days, so activity spans several snapshots rather than one day. Cost: about $${weeklyGas} of gas per week, capital stays exposed. Time: 10 minutes a week for ${hold} days.`,
    `Track the position weekly against this snapshot: if ${p.name}'s TVL falls more than 30% from $${Math.round(p.tvl_usd / 1e6)}M or withdrawals pause, exit first and ask questions after. Cost: no fee to check. Time: 5 minutes a week.`,
    `Check points or rewards only inside ${p.name}'s own app, keep a log of wallet, dates, amounts and transaction hashes, and never pay a fee or share a seed phrase to claim. Cost: nothing but the log. Time: 10 minutes at the end of the hold.`,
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
  signal_score: number;
  model: {
    peer_multiple: number; peer_count: number; momentum: number;
    maturity: number; breadth: number; role: number;
  };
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
      bear_usd: Math.max(1, Math.round(s.implied * 0.45)),
      bull_usd: Math.round(s.implied * 1.9),
      signal_score: s.signal,
      model: {
        peer_multiple: round(s.peerMultiple), peer_count: s.peerCount,
        momentum: round(s.momentum), maturity: round(s.maturity),
        breadth: round(s.breadth), role: s.role,
      },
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
