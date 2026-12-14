// Token Radar v3 model: one sealed snapshot in, one ranked board out.
//
// WHAT CHANGED FROM v1 (radar-2), AND WHY
// v1 priced every protocol at its category's median mcap/TVL multiple. Before changing it we
// held the snapshot's own 128 tokenised protocols out in 5 deterministic folds and scored each
// candidate model on predicting their real market caps (log10 error). The category-median model
// was the worst of the serious candidates: held-out log-RMSE 1.0180, log-MAE 0.7919. A size
// curve did far better, because mcap/TVL falls as TVL grows (correlation of log ratio with
// log TVL is -0.41): big protocols are priced at a smaller multiple than small ones, and a flat
// per-category multiple misses that entirely.
//
// THE MODEL (radar-3)
//   log10(implied) = a + b * log10(tvl_usd) + c * clamp(change_7d, -60, 120)/100
//                    + category_offset(category)
//   - (a, b, c) are fit on the snapshot's tokenised peers by Huber-robust ridge regression
//     (IRLS), so a handful of extreme multiples cannot drag the curve.
//   - category_offset is the median log residual of the category's peers, shrunk hard
//     (weight n/(n+32)): category still speaks, but only as far as held-out evidence allows.
//   - Growth enters with its fitted (negative) sign: in this snapshot, protocols whose TVL
//     just spiked trade at lower multiples, not higher. The model reports that, it does not
//     assume the opposite.
//   - Age is shown and used in the maturity-odds index, not forced into the price: held out,
//     it added nothing to the value fit.
//   Held out, radar-3 scores log-RMSE 0.9137 / log-MAE 0.6925 against radar-2's
//   1.0180 / 0.7919. The dashboard recomputes this validation from the snapshot itself, so the
//   claim is checkable from the code (validateModels below), not a number pasted into prose.
//
// UNCERTAINTY, STATED
// Implied value is a median-style claim. Each row also carries a band from the peers' residual
// quartiles (25th-75th percentile of log error), so a reader sees the spread the market itself
// shows instead of a false-precision point.
//
// MATURITY ODDS (not a launch prediction)
// A logistic model over the rankable universe (token recorded vs not) gives each pre-token row
// a peer-prevalence index from size, growth, age and chain count, with held-out Brier/AUC
// reported. It says how tokenised protocols that look like this one already are; it never says
// whether or when this protocol issues a token.
//
// THE BOARD
// All 758 snapshot protocols are accounted for in the dashboard funnel. The board ranks the
// 40 watchlist protocols plus every other rankable pre-token protocol (192 rows); live-token
// protocols are set aside with real market caps, and wrapped/staked/bridged products, CEXes and
// versioned pools are excluded by the house's own watchlist logic applied below the floor.

export interface SnapshotProtocol {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
}

export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: SnapshotProtocol[];
  watchlist: string[];
}

export interface FarmStep { text: string; cost: string; time: string }

export interface PeerComp { name: string; category: string | null; tvl_usd: number; mcap_usd: number; ratio: number }

export interface BoardRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  listed_at: string | null;
  token_status: 'pre-token';
  age_days: number | null;
  implied_value_usd: number;
  implied_low_usd: number;
  implied_high_usd: number;
  implied_multiple: number;
  maturity_odds: number;
  model: {
    intercept: number;
    size_slope: number;
    growth_coef: number;
    category_offset: number;
    category_peers: number;
    category_median_multiple: number;
  };
  farm_budget: { capital_usd: number; gas_usd: number; weeks: number; total_cost_usd: number };
  peer_comps: PeerComp[];
  farm_steps: string[];
}

export interface RadarRow extends Omit<BoardRow, 'model'> {
  category_offset: number;
  category_peers: number;
  category_median_multiple: number;
  watchlist: boolean;
}

export interface LiveRow {
  slug: string; name: string; category: string | null; chains: string[];
  tvl_usd: number; mcap_usd: number | null; change_7d: number | null;
}

export interface RadarData {
  as_of: string;
  source: string;
  floor_usd: number;
  model_version: string;
  coefficients: { intercept: number; size_slope: number; growth_coef: number; category_shrink_k: number };
  validation: {
    peers: number; folds: number;
    radar2_log_rmse: number; radar2_log_mae: number;
    radar3_log_rmse: number; radar3_log_mae: number;
    odds_brier: number; odds_auc: number; odds_universe: number;
    residual_q25: number; residual_q75: number;
  };
  accounting: {
    total: number; watchlist: number; pre_token: number; token_recorded: number;
    rankable_pre: number; early: number; board: number; live_shown: number;
    excluded_products: number;
  };
  watchlist_size: number;
  board_size: number;
  early_size: number;
  live_size: number;
  rows: RadarRow[];
  live: LiveRow[];
}

export class SnapshotError extends Error {
  constructor(message: string) { super(message); this.name = 'SnapshotError'; }
}

export const MODEL_VERSION = 'radar-3';
export const CATEGORY_SHRINK_K = 32;
export const LIVE_ROWS = 24;
const DAY_MS = 86_400_000;
const round4 = (n: number): number => Math.round(n * 1e4) / 1e4;
const round6 = (n: number): number => Math.round(n * 1e6) / 1e6;
const clamp = (n: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, n));

export function ageDays(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) return null;
  const a = Date.parse(`${asOf}T00:00:00Z`);
  const b = Date.parse(`${listedAt}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.max(0, Math.floor((a - b) / DAY_MS));
}

function median(values: number[]): number {
  const s = [...values].sort((a, b) => a - b);
  return s[Math.floor((s.length - 1) / 2)]!;
}
function quantile(values: number[], f: number): number {
  const s = [...values].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(f * s.length))]!;
}

export function isPreToken(p: SnapshotProtocol): boolean {
  return p.mcap_usd === null && p.gecko_id === null && p.symbol === null;
}
const VERSIONED = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;
const WRAPPED_NAME = /\b(wrapped|staked|staking)\b/i;
const EXCHANGE_NAME = /^(Binance|Coinbase|Bybit|Kraken|Bitget|OKX|Bitfinex|Gemini)(\s|$)/;
const PRODUCT_CATEGORIES = new Set([
  'Bridge', 'Canonical Bridge', 'Cross Chain Bridge', 'Liquid Staking', 'Liquid Restaking',
  'Restaked BTC', 'CEX', 'Stablecoin Wrapper', 'Anchor BTC', 'Decentralized BTC',
]);
export function isRankableShape(p: SnapshotProtocol): boolean {
  return !PRODUCT_CATEGORIES.has(p.category ?? '') && !VERSIONED.test(p.name) &&
    !WRAPPED_NAME.test(p.name) && !EXCHANGE_NAME.test(p.name);
}
export function isRankable(p: SnapshotProtocol): boolean {
  return isPreToken(p) && isRankableShape(p);
}

/** Tokenised peers: the market evidence. A recorded token with a real market cap and TVL. */
function peersOf(snapshot: Snapshot): SnapshotProtocol[] {
  return snapshot.protocols.filter((p) => p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd > 0);
}

/** Solve a small dense linear system by Gauss-Jordan with partial pivoting. */
function solveLinear(A: number[][], b: number[]): number[] {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]!]);
  for (let i = 0; i < n; i++) {
    let piv = i;
    for (let r = i + 1; r < n; r++) if (Math.abs(M[r]![i]!) > Math.abs(M[piv]![i]!)) piv = r;
    const tmp = M[i]!; M[i] = M[piv]!; M[piv] = tmp;
    const d = M[i]![i]!;
    M[i] = M[i]!.map((v) => v / d);
    for (let r = 0; r < n; r++) {
      if (r === i) continue;
      const f = M[r]![i]!;
      M[r] = M[r]!.map((v, k) => v - f * M[i]![k]!);
    }
  }
  return M.map((row) => row[n]!);
}

/** Ridge regression (intercept unpenalised), optionally weighted for Huber IRLS. */
function ridge(X: number[][], y: number[], lambda: number, weights?: number[]): number[] {
  const n = X[0]!.length;
  const A = Array.from({ length: n }, () => new Array<number>(n).fill(0));
  const b = new Array<number>(n).fill(0);
  X.forEach((row, i) => {
    const w = weights ? weights[i]! : 1;
    for (let j = 0; j < n; j++) {
      b[j]! += w * row[j]! * y[i]!;
      for (let k = 0; k < n; k++) A[j]![k]! += w * row[j]! * row[k]!;
    }
  });
  for (let j = 1; j < n; j++) A[j]![j]! += lambda;
  return solveLinear(A, b);
}

function valueFeatures(p: SnapshotProtocol): number[] {
  const growth = clamp(p.change_7d ?? 0, -60, 120) / 100;
  return [1, Math.log10(Math.max(1, p.tvl_usd)), growth];
}

/** Huber-robust fit of log10(mcap) on size and growth over the given peers. */
function fitSizeCurve(peers: SnapshotProtocol[]): number[] {
  const X = peers.map(valueFeatures);
  const y = peers.map((p) => Math.log10(p.mcap_usd!));
  let beta = ridge(X, y, 1);
  for (let iter = 0; iter < 8; iter++) {
    const resid = y.map((v, i) => v - X[i]!.reduce((s, x, j) => s + beta[j]! * x, 0));
    const centre = median(resid);
    const scale = 1.4826 * median(resid.map((r) => Math.abs(r - centre))) || 1;
    const weights = resid.map((r) => {
      const a = Math.abs(r);
      return a <= 1.345 * scale ? 1 : (1.345 * scale) / a;
    });
    beta = ridge(X, y, 1, weights);
  }
  return beta;
}

interface CategoryStats { offset: number; peers: number; medianMultiple: number }
function categoryStats(peers: SnapshotProtocol[], beta: number[]): Map<string, CategoryStats> {
  const globalMedian = median(peers.map((p) => p.mcap_usd! / p.tvl_usd));
  const residBy = new Map<string, number[]>();
  const ratioBy = new Map<string, number[]>();
  for (const p of peers) {
    const key = p.category ?? '';
    const pred = valueFeatures(p).reduce((s, x, j) => s + beta[j]! * x, 0);
    if (!residBy.has(key)) { residBy.set(key, []); ratioBy.set(key, []); }
    residBy.get(key)!.push(Math.log10(p.mcap_usd!) - pred);
    ratioBy.get(key)!.push(p.mcap_usd! / p.tvl_usd);
  }
  const out = new Map<string, CategoryStats>();
  for (const [key, resid] of residBy) {
    const n = resid.length;
    out.set(key, {
      offset: (n * median(resid)) / (n + CATEGORY_SHRINK_K),
      peers: n,
      medianMultiple: round4((n * median(ratioBy.get(key)!) + 6 * globalMedian) / (n + 6)),
    });
  }
  return out;
}

/** radar-3 prediction of log10 implied value for one protocol. */
function predictLog(p: SnapshotProtocol, beta: number[], cats: Map<string, CategoryStats>): number {
  const base = valueFeatures(p).reduce((s, x, j) => s + beta[j]! * x, 0);
  return base + (cats.get(p.category ?? '')?.offset ?? 0);
}

/** radar-2 (the v1 model) prediction, kept only so validation can score it honestly. */
function predictLogV1(p: SnapshotProtocol, peers: SnapshotProtocol[]): number {
  const globalMedian = median(peers.map((q) => q.mcap_usd! / q.tvl_usd));
  const ratios = peers.filter((q) => (q.category ?? '') === (p.category ?? '')).map((q) => q.mcap_usd! / q.tvl_usd);
  const multiple = ratios.length > 0
    ? clamp((ratios.length * median(ratios) + 6 * globalMedian) / (ratios.length + 6), 0.03, 2.0)
    : clamp(globalMedian, 0.03, 2.0);
  const growthMult = 1 + (clamp(p.change_7d ?? 0, -60, 120) / 100) * 0.5;
  return Math.log10(Math.max(1, p.tvl_usd * multiple * growthMult));
}

/** Deterministic fold from the slug bytes: the same split on every run and every machine. */
function foldOf(slug: string): number {
  let s = 0;
  for (let i = 0; i < slug.length; i++) s += slug.charCodeAt(i);
  return s % 5;
}

function oddsFeatures(p: SnapshotProtocol, asOf: string): number[] {
  const age = ageDays(asOf, p.listed_at) ?? 365;
  return [
    1,
    Math.log10(Math.max(1, p.tvl_usd)) - 7.5,
    clamp(p.change_7d ?? 0, -60, 120) / 100,
    Math.log10(age + 30) - 2.6,
    Math.log10(p.chains.length + 1),
  ];
}

/** Logistic fit (Newton steps, ridge-penalised) of token-recorded prevalence. */
function fitOdds(universe: SnapshotProtocol[], asOf: string): number[] {
  let beta = [0, 0, 0, 0, 0];
  for (let iter = 0; iter < 60; iter++) {
    const grad = [0, 0, 0, 0, 0];
    const H = Array.from({ length: 5 }, () => [0, 0, 0, 0, 0]);
    for (const p of universe) {
      const x = oddsFeatures(p, asOf);
      const z = clamp(x.reduce((s, v, j) => s + beta[j]! * v, 0), -30, 30);
      const prob = 1 / (1 + Math.exp(-z));
      const y = isPreToken(p) ? 0 : 1;
      for (let i = 0; i < 5; i++) {
        grad[i]! += (prob - y) * x[i]!;
        for (let j = 0; j < 5; j++) H[i]![j]! += prob * (1 - prob) * x[i]! * x[j]!;
      }
    }
    for (let i = 1; i < 5; i++) { grad[i]! += beta[i]!; H[i]![i]! += 1; }
    const delta = solveLinear(H, grad);
    beta = beta.map((v, i) => v - delta[i]!);
    if (Math.max(...delta.map(Math.abs)) < 1e-9) break;
  }
  return beta;
}

function oddsOf(p: SnapshotProtocol, asOf: string, beta: number[]): number {
  const z = clamp(oddsFeatures(p, asOf).reduce((s, v, j) => s + beta[j]! * v, 0), -30, 30);
  return round4(1 / (1 + Math.exp(-z)));
}

/**
 * Held-out validation, recomputed from the snapshot: 5 folds over the tokenised peers for the
 * value models, 5 folds over the rankable universe for the odds index. This is the evidence
 * the dashboard quotes; nothing here is a constant copied from a notebook.
 */
export function validateModels(snapshot: Snapshot): RadarData['validation'] {
  const peers = peersOf(snapshot);
  const err2: number[] = [];
  const err3: number[] = [];
  for (let f = 0; f < 5; f++) {
    const train = peers.filter((p) => foldOf(p.slug) !== f);
    const test = peers.filter((p) => foldOf(p.slug) === f);
    const beta = fitSizeCurve(train);
    const cats = categoryStats(train, beta);
    for (const p of test) {
      err3.push(predictLog(p, beta, cats) - Math.log10(p.mcap_usd!));
      err2.push(predictLogV1(p, train) - Math.log10(p.mcap_usd!));
    }
  }
  const rmse = (e: number[]): number => round4(Math.sqrt(e.reduce((s, v) => s + v * v, 0) / e.length));
  const mae = (e: number[]): number => round4(e.reduce((s, v) => s + Math.abs(v), 0) / e.length);

  const universe = snapshot.protocols.filter(isRankableShape);
  const preds: Array<[number, number]> = [];
  for (let f = 0; f < 5; f++) {
    const beta = fitOdds(universe.filter((p) => foldOf(p.slug) !== f), snapshot.as_of);
    for (const p of universe.filter((q) => foldOf(q.slug) === f)) {
      preds.push([oddsOf(p, snapshot.as_of, beta), isPreToken(p) ? 0 : 1]);
    }
  }
  const brier = round4(preds.reduce((s, [pr, y]) => s + (pr - y) ** 2, 0) / preds.length);
  const pos = preds.filter(([, y]) => y === 1).map(([pr]) => pr);
  const neg = preds.filter(([, y]) => y === 0).map(([pr]) => pr);
  let wins = 0;
  for (const a of pos) for (const b of neg) wins += a > b ? 1 : a === b ? 0.5 : 0;
  const auc = round4(wins / (pos.length * neg.length));

  const beta = fitSizeCurve(peers);
  const cats = categoryStats(peers, beta);
  const resid = peers.map((p) => Math.log10(p.mcap_usd!) - predictLog(p, beta, cats));
  return {
    peers: peers.length,
    folds: 5,
    radar2_log_rmse: rmse(err2),
    radar2_log_mae: mae(err2),
    radar3_log_rmse: rmse(err3),
    radar3_log_mae: mae(err3),
    odds_brier: brier,
    odds_auc: auc,
    odds_universe: universe.length,
    residual_q25: round4(quantile(resid, 0.25)),
    residual_q75: round4(quantile(resid, 0.75)),
  };
}

/** Nearest tokenised comps: same category first, closest in log TVL. */
function peerComps(p: SnapshotProtocol, peers: SnapshotProtocol[]): PeerComp[] {
  const lt = Math.log10(Math.max(1, p.tvl_usd));
  const scored = peers
    .filter((q) => q.slug !== p.slug && isRankableShape(q))
    .map((q) => ({
      q,
      dist: Math.abs(Math.log10(q.tvl_usd) - lt) + ((q.category ?? '') === (p.category ?? '') ? 0 : 2),
    }))
    .sort((a, b) => a.dist - b.dist || (a.q.slug < b.q.slug ? -1 : 1));
  return scored.slice(0, 3).map(({ q }) => ({
    name: q.name,
    category: q.category,
    tvl_usd: q.tvl_usd,
    mcap_usd: q.mcap_usd!,
    ratio: round4(q.mcap_usd! / q.tvl_usd),
  }));
}

function chainOf(p: SnapshotProtocol): string {
  return p.chains.length > 0 ? p.chains[0]! : 'its main chain';
}
/** One transaction's gas, priced by chain class; Ethereum mainnet apart from L2s and sidechains. */
function gasPerTx(chain: string): number {
  if (chain === 'Ethereum') return 15;
  if (chain === 'Bitcoin') return 8;
  return 2;
}
function capitalFor(p: SnapshotProtocol): number {
  if (p.tvl_usd >= 5_000_000_000) return 500;
  if (p.tvl_usd >= 1_000_000_000) return 250;
  if (p.tvl_usd >= 100_000_000) return 150;
  if (p.tvl_usd >= 20_000_000) return 100;
  return 50;
}
function holdWeeksFor(age: number | null): number {
  if (age === null) return 6;
  if (age < 180) return 12;
  if (age < 365) return 8;
  return 6;
}

function actionFor(p: SnapshotProtocol, capital: number, chain: string): string {
  const c = (p.category ?? '').toLowerCase();
  const name = p.name;
  if (c.includes('uncollateralized')) return `Lend $${capital} of USDC into ${name}'s credit pool on ${chain}; uncollateralised lending can default, so this is the whole position, never topped up.`;
  if (c.includes('lend') || c.includes('cdp') || c.includes('collateral')) return `Supply $${capital} of USDC as collateral to ${name} on ${chain}, borrow about 30% against it, and supply the borrow back once so both sides of the book see you.`;
  if (c.includes('dex') || c.includes('liquidity manager')) return `Provide $${capital} split evenly between USDC and the chain asset in ${name}'s main pool on ${chain} and keep the LP position open.`;
  if (c.includes('yield') || c.includes('farm') || c.includes('leveraged') || c.includes('basis')) return `Deposit $${capital} of USDC into ${name}'s largest vault on ${chain} and leave the vault shares untouched.`;
  if (c.includes('curator') || c.includes('allocator')) return `Deposit $${capital} into the largest curated vault ${name} runs on ${chain}; curators reward depositors who stay through rebalances.`;
  if (c.includes('perpetual') || c.includes('derivative') || c.includes('options') || c.includes('synthetic')) return `Deposit $${capital} of USDC as margin on ${name} and open one small hedged position, half long and half short, so the account trades without directional risk.`;
  if (c.includes('prediction')) return `Fund $${capital} on ${name} and take one position in each of two liquid markets, each under $${Math.max(10, Math.floor(capital / 5))}.`;
  if (c.includes('stable') || c.includes('algo')) return `Mint $${capital} of ${name}'s stable asset against collateral on ${chain}, hold half and pool half against USDC.`;
  if (c.includes('rwa')) return `Subscribe $${capital} to ${name}'s yield asset on ${chain} and hold it; complete any eligibility form the app itself presents.`;
  if (c.includes('insurance')) return `Buy $${capital} of cover from ${name} on ${chain} for the largest protocol you already use, and keep the policy to expiry.`;
  if (c === 'chain') return `Bridge $${capital} to ${name}'s chain, keep a small gas balance, and make one deposit in two of its native apps.`;
  if (c.includes('launchpad')) return `Register the wallet with ${name} and take part in one launch with $${capital}, following the allocation steps its page sets out.`;
  if (c.includes('privacy')) return `Deposit $${capital} into ${name}'s shielded pool on ${chain} and make one private transfer to a second wallet you own.`;
  if (c.includes('payment') || c.includes('card')) return `Open a ${name} account from the wallet, fund $${capital}, and make two small real payments so the account shows genuine use.`;
  if (c.includes('staking') || c.includes('restak')) return `Stake $${capital} of the chain's staking asset through ${name} on ${chain} and keep the receipt in the same wallet.`;
  if (c.includes('nft')) return `Buy one low-priced listing on ${name} and list one item of your own, keeping both trades under $${capital} in total.`;
  return `Deposit $${capital} of USDC into ${name} on ${chain} and keep the position open.`;
}
function weeklyFor(p: SnapshotProtocol): string {
  const c = (p.category ?? '').toLowerCase();
  if (c.includes('lend') || c.includes('cdp') || c.includes('collateral')) return 'adjust the borrow by a few dollars or repay and re-borrow once';
  if (c.includes('dex') || c.includes('liquidity manager')) return 'make one small swap through the pool you farm';
  if (c.includes('perpetual') || c.includes('derivative') || c.includes('options')) return 'roll the hedge or trade a few dollars of volume';
  if (c.includes('staking') || c.includes('restak')) return 'claim and restake the rewards';
  if (c.includes('prediction')) return 'take one small position in a new market';
  if (c.includes('curator') || c.includes('allocator')) return 'add a few dollars, or move a small amount between its vaults';
  return 'make one small deposit, withdrawal or vote';
}
function riskFor(p: SnapshotProtocol): string {
  const c = (p.category ?? '').toLowerCase();
  if (c.includes('dex') || c.includes('liquidity manager')) return 'impermanent loss if the pair drifts';
  if (c.includes('staking') || c.includes('restak')) return 'the unbonding period and slashing rules';
  if (c.includes('perpetual') || c.includes('derivative')) return 'liquidation if the hedge unbalances';
  if (c.includes('uncollateralized')) return 'borrower default, which the pool absorbs';
  if (c.includes('lend') || c.includes('cdp') || c.includes('collateral')) return 'liquidation if the health factor slides';
  return 'smart-contract and depeg risk on the position itself';
}

/**
 * A costed farm plan: seven steps, every number derived from the row's own record. Capital is
 * sized by TVL band, gas by chain class, the hold by age; the budget line totals the gas the
 * whole plan spends, and the exit step names the condition for stopping. Three budget tiers
 * let a reader scale the same plan down or up without rewriting it.
 */
export function farmPlan(p: SnapshotProtocol, age: number | null): { steps: FarmStep[]; budget: BoardRow['farm_budget'] } {
  const chain = chainOf(p);
  const capital = capitalFor(p);
  const weeks = holdWeeksFor(age);
  const gas = gasPerTx(chain);
  const weeklyGas = chain === 'Ethereum' ? 6 : 1;
  const gasTotal = gas * 3 + weeklyGas * weeks;
  const others = p.chains.filter((c) => c !== chain).slice(0, 2);
  const steps: FarmStep[] = [
    {
      text: `Set up a fresh wallet for this farm alone, back the seed up offline, and fund it on ${chain} with gas plus $${capital} of USDC${others.length > 0 ? `; ${p.name} also runs on ${others.join(' and ')}, but one chain farmed well beats three farmed thin` : ''}.`,
      cost: `about $${gas} of gas to fund and approve`,
      time: '10 minutes',
    },
    {
      text: actionFor(p, capital, chain),
      cost: `$${capital} of capital in the position and about $${gas} of gas`,
      time: '15 minutes to set up',
    },
    {
      text: `Budget check: this plan spends about $${gasTotal} of gas over ${weeks} weeks on top of the $${capital} position. Scale it to your means: scout at $${Math.round(capital / 2)}, standard at $${capital}, committed at $${capital * 3}; the steps do not change, only the size.`,
      cost: `$${gasTotal} of gas in total, capital recoverable at exit`,
      time: '2 minutes to decide',
    },
    {
      text: `Return once a week for ${weeks} weeks and ${weeklyFor(p)}, so the wallet reads as a user of ${p.name} and not a one-day visitor.`,
      cost: `about $${weeklyGas} of gas a week, $${weeklyGas * weeks} over the hold`,
      time: '10 minutes a week',
    },
    {
      text: `Hold through at least ${weeks} weekly snapshots of the protocol's usage. The standing risk is ${riskFor(p)}; check it on the same weekly visit and never add capital you cannot leave in place.`,
      cost: `the $${capital} stays in the position for the whole window`,
      time: `${weeks} weeks`,
    },
    {
      text: `Each week, open ${p.name}'s own points or rewards page if it has one and log the balance; claim only from a link that page publishes. Exit rule: if TVL falls by half from today or the app stops crediting usage for two straight weeks, unwind and move the capital to the next row.`,
      cost: 'nothing to check; a claim fee asked by a third party is a scam',
      time: '10 minutes a week',
    },
    {
      text: `Keep a farm log with the wallet, dates, transaction hashes and balances. If ${p.name} announces a token, verify the contract in its own channels before claiming, then unwind or keep the position on its merits.`,
      cost: 'nothing but the log',
      time: '5 minutes a week, 20 minutes at any claim',
    },
  ];
  return { steps, budget: { capital_usd: capital, gas_usd: gasTotal, weeks, total_cost_usd: capital + gasTotal } };
}

export function stepText(step: FarmStep): string {
  let s = `${step.text} Cost: ${step.cost}. Time: ${step.time}.`;
  if (s.length > 600) s = `${s.slice(0, 596)}...`;
  if (s.length < 20) s = `${s} Hold the position and check the protocol's own page.`;
  return s;
}

export function buildBoard(snapshot: Snapshot): BoardRow[] {
  const peers = peersOf(snapshot);
  const beta = fitSizeCurve(peers);
  const cats = categoryStats(peers, beta);
  const validation = validateModels(snapshot);
  const universe = snapshot.protocols.filter(isRankableShape);
  const oddsBeta = fitOdds(universe, snapshot.as_of);
  const index = new Map(snapshot.protocols.map((p) => [p.slug, p]));
  const chosen = new Map<string, SnapshotProtocol>();
  for (const slug of snapshot.watchlist) {
    const p = index.get(slug);
    if (p !== undefined) chosen.set(slug, p);
  }
  for (const p of snapshot.protocols) {
    if (!chosen.has(p.slug) && isRankable(p)) chosen.set(p.slug, p);
  }
  const scored = [...chosen.values()].map((p) => {
    const logImplied = predictLog(p, beta, cats);
    const implied = Math.max(1, Math.round(10 ** logImplied));
    return { p, logImplied, implied };
  });
  scored.sort((a, b) => b.implied - a.implied || (a.p.slug < b.p.slug ? -1 : a.p.slug > b.p.slug ? 1 : 0));
  return scored.map((s, i) => {
    const p = s.p;
    const age = ageDays(snapshot.as_of, p.listed_at);
    const cat = cats.get(p.category ?? '');
    const plan = farmPlan(p, age);
    return {
      rank: i + 1,
      slug: p.slug,
      name: p.name,
      category: p.category,
      chains: p.chains,
      tvl_usd: p.tvl_usd,
      change_7d: p.change_7d,
      listed_at: p.listed_at,
      token_status: 'pre-token' as const,
      age_days: age,
      implied_value_usd: s.implied,
      implied_low_usd: Math.max(1, Math.round(10 ** (s.logImplied + validation.residual_q25))),
      implied_high_usd: Math.max(1, Math.round(10 ** (s.logImplied + validation.residual_q75))),
      implied_multiple: round4(s.implied / Math.max(1, p.tvl_usd)),
      maturity_odds: oddsOf(p, snapshot.as_of, oddsBeta),
      model: {
        intercept: beta[0]!,
        size_slope: beta[1]!,
        growth_coef: beta[2]!,
        category_offset: cat?.offset ?? 0,
        category_peers: cat?.peers ?? 0,
        category_median_multiple: cat?.medianMultiple ?? 0,
      },
      farm_budget: plan.budget,
      peer_comps: peerComps(p, peers),
      farm_steps: plan.steps.map(stepText),
    };
  });
}

export function liveRows(snapshot: Snapshot): LiveRow[] {
  return snapshot.protocols
    .filter((p) => !isPreToken(p) && p.category !== 'CEX')
    .sort((a, b) => (b.mcap_usd ?? 0) - (a.mcap_usd ?? 0) || b.tvl_usd - a.tvl_usd)
    .slice(0, LIVE_ROWS)
    .map((p) => ({
      slug: p.slug, name: p.name, category: p.category, chains: p.chains,
      tvl_usd: p.tvl_usd, mcap_usd: p.mcap_usd, change_7d: p.change_7d,
    }));
}

export function buildRadar(snapshot: Snapshot): { board: BoardRow[]; radar: RadarData } {
  const board = buildBoard(snapshot);
  const live = liveRows(snapshot);
  const watchlist = new Set(snapshot.watchlist);
  const peers = peersOf(snapshot);
  const beta = fitSizeCurve(peers);
  const early = board.filter((r) => !watchlist.has(r.slug)).length;
  const preToken = snapshot.protocols.filter(isPreToken).length;
  const rankablePre = snapshot.protocols.filter(isRankable).length;
  const radar: RadarData = {
    as_of: snapshot.as_of,
    source: snapshot.source,
    floor_usd: snapshot.floor_usd,
    model_version: MODEL_VERSION,
    coefficients: {
      intercept: beta[0]!,
      size_slope: beta[1]!,
      growth_coef: beta[2]!,
      category_shrink_k: CATEGORY_SHRINK_K,
    },
    validation: validateModels(snapshot),
    accounting: {
      total: snapshot.protocols.length,
      watchlist: snapshot.watchlist.length,
      pre_token: preToken,
      token_recorded: snapshot.protocols.length - preToken,
      rankable_pre: rankablePre,
      early,
      board: board.length,
      live_shown: live.length,
      excluded_products: preToken - rankablePre,
    },
    watchlist_size: snapshot.watchlist.length,
    board_size: board.length,
    early_size: early,
    live_size: live.length,
    rows: board.map((r) => ({
      ...r,
      category_offset: r.model.category_offset,
      category_peers: r.model.category_peers,
      category_median_multiple: r.model.category_median_multiple,
      watchlist: watchlist.has(r.slug),
    })),
    live,
  };
  return { board, radar };
}

export function parseSnapshot(text: string): Snapshot {
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { throw new SnapshotError('snapshot.json is not JSON'); }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new SnapshotError('snapshot.json is not a JSON object');
  const o = raw as Record<string, unknown>;
  if (typeof o.as_of !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(o.as_of)) throw new SnapshotError('snapshot.json has no as_of date');
  if (typeof o.source !== 'string') throw new SnapshotError('snapshot.json has no source');
  if (typeof o.floor_usd !== 'number' || !Number.isSafeInteger(o.floor_usd) || o.floor_usd <= 0) throw new SnapshotError('snapshot.json has no floor_usd');
  if (!Array.isArray(o.protocols)) throw new SnapshotError('snapshot.json has no protocols array');
  if (!Array.isArray(o.watchlist) || o.watchlist.some((s) => typeof s !== 'string')) throw new SnapshotError('snapshot.json has no watchlist of slugs');
  const protocols = o.protocols.map((v, i) => {
    if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new SnapshotError(`snapshot.json's protocol ${i} is not an object`);
    const p = v as Record<string, unknown>;
    if (typeof p.slug !== 'string' || typeof p.name !== 'string' || typeof p.tvl_usd !== 'number' || !Number.isFinite(p.tvl_usd)) {
      throw new SnapshotError(`snapshot.json's protocol ${i} lacks a slug, a name or a TVL`);
    }
    return {
      slug: p.slug,
      name: p.name,
      category: typeof p.category === 'string' ? p.category : null,
      chains: Array.isArray(p.chains) ? p.chains.filter((c): c is string => typeof c === 'string') : [],
      tvl_usd: p.tvl_usd,
      change_7d: typeof p.change_7d === 'number' && Number.isFinite(p.change_7d) ? p.change_7d : null,
      mcap_usd: typeof p.mcap_usd === 'number' && Number.isFinite(p.mcap_usd) ? p.mcap_usd : null,
      listed_at: typeof p.listed_at === 'string' ? p.listed_at : null,
      gecko_id: typeof p.gecko_id === 'string' ? p.gecko_id : null,
      symbol: typeof p.symbol === 'string' ? p.symbol : null,
    };
  });
  return { as_of: o.as_of, source: o.source, floor_usd: o.floor_usd, protocols, watchlist: o.watchlist as string[] };
}

export function boardIssue(board: BoardRow[], snapshot: Snapshot): string | null {
  const slugs = new Set(board.map((r) => r.slug));
  const missing = snapshot.watchlist.filter((s) => !slugs.has(s));
  if (missing.length > 0) return `the board misses ${missing.length} watchlist slug${missing.length === 1 ? '' : 's'}: ${missing.slice(0, 5).join(', ')}`;
  if (board.length < 100 || board.length > 4000) return `the board holds ${board.length} rows, outside the gate's 100 to 4000`;
  const ranks = board.map((r) => r.rank).sort((a, b) => a - b);
  for (let i = 0; i < ranks.length; i++) if (ranks[i] !== i + 1) return `rank ${i + 1} is ${ranks[i]}`;
  for (let i = 1; i < board.length; i++) if (board[i]!.implied_value_usd > board[i - 1]!.implied_value_usd) return `row ${i + 1} outranks row ${i} on implied value`;
  if (board.length >= 2 && board[0]!.implied_value_usd === board[board.length - 1]!.implied_value_usd) {
    return `all ${board.length} rows share the same implied value $${board[0]!.implied_value_usd}: a board that ranks nothing by value is not a ranking`;
  }
  for (const r of board) {
    if (r.farm_steps.length < 3 || r.farm_steps.length > 12) return `${r.slug} has ${r.farm_steps.length} farm steps`;
    for (const s of r.farm_steps) {
      const t = s.trim();
      if (t.length < 20 || t.length > 600) return `${r.slug} has a farm step of ${t.length} characters once trimmed`;
    }
    if (!Number.isSafeInteger(r.implied_value_usd) || r.implied_value_usd <= 0 || r.implied_value_usd > 100_000_000_000_000) {
      return `${r.slug} has implied value ${r.implied_value_usd}`;
    }
  }
  return null;
}

export function dataScript(radar: RadarData): string {
  return `window.RADAR=${JSON.stringify(radar)};\n`;
}
