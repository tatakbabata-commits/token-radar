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

export const MODEL_VERSION = 'radar-2';
export const MODEL = {
  multiple_min: 0.03,
  multiple_max: 1.5,
  category_min_sample: 4,
  growth_weight: 0.35,
  growth_floor: -50,
  growth_cap: 100,
  maturity_floor: 0.65,
  maturity_range: 0.35,
  maturity_days: 1095,
  unknown_age_days: 300,
  breadth_per_chain: 0.03,
  breadth_max_chains: 5,
};

const NON_LAUNCH_CATEGORIES = new Set([
  'Bridge', 'Canonical Bridge', 'Liquid Staking', 'Liquid Restaking', 'Restaked BTC', 'CEX',
]);
const PRODUCT_LABEL = /\b(wrapped|staked|staking)\b/i;
const VERSION_SUFFIX = /\s(?:v\d+(?:\.\d+)?|\d+\.\d+)$/i;

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function compareSlug(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function isPreToken(protocol: SnapshotProtocol): boolean {
  return protocol.mcap_usd === null && protocol.gecko_id === null && protocol.symbol === null;
}

export function isRankable(protocol: SnapshotProtocol): boolean {
  return isPreToken(protocol)
    && !NON_LAUNCH_CATEGORIES.has(protocol.category ?? '')
    && !PRODUCT_LABEL.test(protocol.name)
    && !VERSION_SUFFIX.test(protocol.name);
}

function ageDays(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) return null;
  const elapsed = Date.parse(`${asOf}T00:00:00Z`) - Date.parse(`${listedAt}T00:00:00Z`);
  return Number.isFinite(elapsed) ? Math.max(0, Math.floor(elapsed / 86_400_000)) : null;
}

function medianMultiple(ratios: number[]): number {
  if (ratios.length === 0) return MODEL.multiple_min;
  const ordered = [...ratios].sort((a, b) => a - b);
  const middle = Math.floor(ordered.length / 2);
  const median = ordered.length % 2 === 1 ? ordered[middle] : (ordered[middle - 1] + ordered[middle]) / 2;
  return clamp(median, MODEL.multiple_min, MODEL.multiple_max);
}

function marketMultiples(protocols: SnapshotProtocol[]) {
  const global: number[] = [];
  const categories = new Map<string | null, number[]>();
  for (const protocol of protocols) {
    const { category, mcap_usd: cap, tvl_usd: tvl } = protocol;
    if (isPreToken(protocol) || cap === null || cap <= 0 || tvl <= 0) continue;
    const ratio = cap / tvl;
    global.push(ratio);
    const peers = categories.get(category);
    if (peers) peers.push(ratio);
    else categories.set(category, [ratio]);
  }

  const overall = medianMultiple(global);
  const byCategory = new Map([...categories].map(([category, ratios]) => {
    const own = ratios.length >= MODEL.category_min_sample;
    return [category, {
      category_multiple: own ? medianMultiple(ratios) : overall,
      multiple_sample: ratios.length,
      multiple_own_category: own,
    }] as const;
  }));
  return { overall, byCategory, sample: global.length };
}

function score(protocol: SnapshotProtocol, asOf: string, market: ReturnType<typeof marketMultiples>) {
  const peers = market.byCategory.get(protocol.category) ?? {
    category_multiple: market.overall,
    multiple_sample: 0,
    multiple_own_category: false,
  };
  const age = ageDays(asOf, protocol.listed_at);
  const growth = clamp(protocol.change_7d ?? 0, MODEL.growth_floor, MODEL.growth_cap);
  const growthFactor = 1 + (growth / 100) * MODEL.growth_weight;
  const matureDays = Math.min(age ?? MODEL.unknown_age_days, MODEL.maturity_days);
  const maturityFactor = MODEL.maturity_floor + (matureDays / MODEL.maturity_days) * MODEL.maturity_range;
  const extraChains = clamp(protocol.chains.length - 1, 0, MODEL.breadth_max_chains);
  const breadthFactor = 1 + extraChains * MODEL.breadth_per_chain;
  const base = protocol.tvl_usd * peers.category_multiple;

  return {
    age_days: age,
    implied_value_usd: Math.max(1, Math.round(base * growthFactor * maturityFactor * breadthFactor)),
    model: {
      ...peers,
      base_value_usd: base,
      growth_pct: growth,
      growth_multiplier: growthFactor,
      maturity_multiplier: maturityFactor,
      breadth_multiplier: breadthFactor,
      age_days: age,
    },
  };
}

// Planning allowances per submitted transaction, in USD.
const GAS_USD = new Map([
  ['Ethereum', 6], ['Bitcoin', 3],
  ['Avalanche', 1], ['Binance', 0.50], ['BSC', 0.50],
  ['Arbitrum', 0.30], ['Optimism', 0.30], ['Base', 0.20], ['Polygon', 0.15],
  ['Hyperliquid L1', 0.15], ['Sui', 0.15], ['Monad', 0.15],
  ['Solana', 0.10], ['Stellar', 0.05], ['Ripple', 0.05],
]);

function capitalFor(tvl: number): number {
  if (tvl >= 5_000_000_000) return 250;
  if (tvl >= 1_000_000_000) return 150;
  if (tvl >= 100_000_000) return 100;
  return 50;
}

type FarmAction = { action: string; transactions: number; minutes: number };
type FarmActivity = {
  capital: string | null;
  weeks: number;
  open: FarmAction;
  weekly: FarmAction;
  exit: FarmAction;
};

function farmActivity(category: string | null): FarmActivity {
  switch (category) {
    case 'Lending':
    case 'Uncollateralized Lending':
      return {
        capital: 'in supplied assets', weeks: 4,
        open: { action: 'Choose a supply market with available withdrawal liquidity. Supply a supported stable asset if the market accepts deposits from your wallet and the minimum fits the budget', transactions: 2, minutes: 15 },
        weekly: { action: 'check the supply balance, earned interest, and available withdrawal liquidity', transactions: 0, minutes: 8 },
        exit: { action: 'withdraw the supplied balance and record the interest received', transactions: 1, minutes: 10 },
      };
    case 'CDP':
    case 'CDP Manager':
      return {
        capital: 'in collateral', weeks: 3,
        open: { action: 'Preview the minimum mint, stability fee, and liquidation price. Open a position only if you can keep minted debt below 20% of your collateral value. Keep the proceeds available for repayment', transactions: 3, minutes: 25 },
        weekly: { action: 'check the collateral ratio and repay part of the debt if the buffer has shrunk', transactions: 1, minutes: 15 },
        exit: { action: 'repay the debt plus accrued fees, then release the collateral', transactions: 2, minutes: 15 },
      };
    case 'Dexs':
    case 'Liquidity Manager':
      return {
        capital: 'in pool liquidity', weeks: 3,
        open: { action: 'Choose an active pool that accepts assets you hold. Preview both deposit amounts and the exit quote, then deposit and save the liquidity receipt', transactions: 3, minutes: 20 },
        weekly: { action: 'check earned fees and whether the position is in range. Collect fees if they exceed the transaction fee', transactions: 1, minutes: 12 },
        exit: { action: 'remove the liquidity and log both asset balances and any fees received', transactions: 2, minutes: 15 },
      };
    case 'Derivatives':
    case 'Interest Rate Derivatives':
      return {
        capital: 'in margin', weeks: 2,
        open: { action: 'Preview the smallest order and its round-trip fees. If you can fully cover its exposure with your margin budget, open and close the position in one session and record the fill prices', transactions: 4, minutes: 25 },
        weekly: { action: 'review fills and compare the realized fees with a fresh order preview', transactions: 0, minutes: 15 },
        exit: { action: 'check for open orders and withdraw unused margin', transactions: 1, minutes: 10 },
      };
    case 'Risk Curators':
    case 'Onchain Capital Allocator':
      return {
        capital: 'in vault shares', weeks: 4,
        open: { action: 'Find a vault that lists this curator or allocator. Check its underlying markets, deposit cap, and withdrawal queue, then deposit a supported asset and save the share balance', transactions: 2, minutes: 20 },
        weekly: { action: 'check for changes in the largest allocation and preview redemption of your share balance', transactions: 0, minutes: 12 },
        exit: { action: 'redeem the shares or enter the withdrawal queue and record the claim date shown in the app', transactions: 2, minutes: 12 },
      };
    case 'Yield':
    case 'Yield Aggregator':
    case 'Basis Trading':
    case 'CeDeFi':
    case 'Farm':
    case 'Leveraged Farming':
      return {
        capital: 'in a receipt-bearing position', weeks: 4,
        open: { action: 'Select a live vault or farm that accepts an asset you hold. Read how it earns yield and check the exit terms, then deposit within the budget without adding leverage', transactions: 2, minutes: 20 },
        weekly: { action: 'compare the redemption quote with the original deposit and record any earned rewards shown in the app', transactions: 0, minutes: 10 },
        exit: { action: 'request redemption and note when the resulting balance can be collected if the strategy has a cooldown', transactions: 2, minutes: 12 },
      };
    case 'RWA':
      return {
        capital: 'in subscription principal if eligible', weeks: 6,
        open: { action: 'Check investor eligibility, minimum subscription, and redemption windows. If eligible and within budget, subscribe to a listed asset and keep the receipt', transactions: 2, minutes: 30 },
        weekly: { action: 'record the latest reported share price and check the cutoff for the next redemption window', transactions: 0, minutes: 10 },
        exit: { action: 'submit a redemption at the next eligible window and record expected settlement', transactions: 2, minutes: 15 },
      };
    case 'Staking Pool':
    case 'Restaking':
    case 'Collateral Markets':
      return {
        capital: 'in staked assets', weeks: 5,
        open: { action: 'Check the posted unbonding period and exposure to slashing. Select a pool with a minimum below the budget, then stake and record the receipt or delegation', transactions: 2, minutes: 20 },
        weekly: { action: 'check the active stake and any change to unbonding terms or validator status', transactions: 0, minutes: 10 },
        exit: { action: 'start unbonding and record the first day you can withdraw', transactions: 2, minutes: 10 },
      };
    case 'Prediction Market':
      return {
        capital: 'as a maximum position size', weeks: 2,
        open: { action: 'Choose a market scheduled to settle within the review period. Read its resolution criteria and preview the spread before placing a small position within the budget', transactions: 2, minutes: 20 },
        weekly: { action: 'review the resolution status and compare the quoted exit price with your entry price', transactions: 0, minutes: 12 },
        exit: { action: 'redeem any settled payout, or review the sell quote if the market is still open', transactions: 1, minutes: 10 },
      };
    case 'Insurance':
      return {
        capital: 'for the cover premium', weeks: 4,
        open: { action: 'Compare cover terms, exclusions, and the premium for the review period. Buy cover only if the premium fits the budget, then save the policy receipt', transactions: 2, minutes: 20 },
        weekly: { action: 'check that the policy is active and record the expiry date and any changes to coverage', transactions: 0, minutes: 8 },
        exit: { action: 'record the expiry date and check for any renewal instructions', transactions: 0, minutes: 5 },
      };
    case 'Stablecoin Wrapper':
    case 'Dual-Token Stablecoin':
    case 'Anchor BTC':
    case 'Decentralized BTC':
    case 'Indexes':
      return {
        capital: 'in the underlying asset', weeks: 3,
        open: { action: 'Preview both mint and redeem quotes for the asset, including any minimum or cooldown. Mint a small balance only if the reverse route is available within budget', transactions: 2, minutes: 18 },
        weekly: { action: 'check the balance and the reverse quote for redeeming to the underlying asset', transactions: 0, minutes: 8 },
        exit: { action: 'redeem the minted units and compare the assets returned with the entry quote', transactions: 2, minutes: 12 },
      };
    case 'Chain':
    case 'Payments':
    case 'Cross Chain Bridge':
      return {
        capital: 'as a transfer budget', weeks: 2,
        open: { action: 'Preview a transfer to an address you control or between two supported networks. Check the minimum and total route fee, then send the smallest supported amount within the budget', transactions: 2, minutes: 18 },
        weekly: { action: 'check transaction finality and save the destination receipt and settled amount', transactions: 0, minutes: 6 },
        exit: { action: 'preview the return route and transfer the remaining test balance back if the fee fits the budget', transactions: 2, minutes: 12 },
      };
    default:
      return {
        capital: null, weeks: 2,
        open: { action: 'Open the official product or test interface. Find a documented wallet action and preview its requirements, minimum, and fees before signing anything', transactions: 0, minutes: 15 },
        weekly: { action: 'recheck the requirements and try the documented action in a public test environment if one is listed', transactions: 0, minutes: 10 },
        exit: { action: 'save the test receipt or the requirements for a live action and disconnect the wallet', transactions: 0, minutes: 5 },
      };
  }
}

export function farmSteps({ slug, category, chains, tvl_usd }: Pick<SnapshotProtocol, 'slug' | 'category' | 'chains' | 'tvl_usd'>): string[] {
  const chain = chains[0]?.trim() ?? '';
  const chainLabel = chain ? `on ${chain}` : 'on a supported chain';
  const gas = GAS_USD.get(chain) ?? 2;
  const { capital, weeks, open, weekly, exit } = farmActivity(category);

  function feeEstimate(transactions: number): string {
    if (transactions === 0) return '$0 in mainnet transaction fees';
    const amount = (gas * transactions).toFixed(2).replace(/\.00$/, '');
    return `about $${amount} in network fees`;
  }

  const steps = [
    [
      `Find the official app for ${slug} ${chainLabel}. Set up a dedicated wallet, keep the recovery phrase offline, and check the app's fee quote before funding it`,
      '$0 to set up the wallet', '10 minutes',
    ],
    [
      open.action,
      capital ? `up to $${capitalFor(tvl_usd)} ${capital} plus ${feeEstimate(open.transactions)}` : 'no capital needed, $0 in mainnet transaction fees',
      `${open.minutes} minutes of hands-on setup`,
    ],
    [
      `Once a week for ${weeks} weeks, ${weekly.action}`,
      weekly.transactions ? `$0 to check, ${feeEstimate(weekly.transactions)} if you transact` : feeEstimate(0),
      `${weekly.minutes} minutes per week for ${weeks} weeks`,
    ],
    [
      'Before closing the plan, check the official app for published rewards, eligible actions, and claim dates. Save the status shown for your wallet',
      '$0 to check eligibility', '8 minutes',
    ],
    [
      `After week ${weeks}, ${exit.action}`,
      exit.transactions ? `${feeEstimate(exit.transactions)} if you transact` : feeEstimate(0),
      `${exit.minutes} minutes of hands-on work${exit.transactions ? ' plus any settlement wait' : ''}`,
    ],
    [
      'Log the wallet, dates, and transaction hashes or quotes. Compare the closing balance with the starting amount and tally the actual fees',
      '$0 to update the log', '5 minutes',
    ],
  ];

  return steps.map(([action, cost, time]) => {
    const estimates = ` Cost: ${cost}. Time: ${time}.`;
    const limit = 600 - estimates.length - 1;
    const description = action.length > limit ? `${action.slice(0, limit).trimEnd()}…` : `${action}.`;
    return `${description}${estimates}`;
  });
}

export function buildRadar(snapshot: Snapshot) {
  const market = marketMultiples(snapshot.protocols);
  const watchlist = new Set(snapshot.watchlist);
  const board = snapshot.protocols.filter(isRankable)
    .map((protocol) => {
      const { slug, name, category, chains, tvl_usd, change_7d, listed_at } = protocol;
      const result = score(protocol, snapshot.as_of, market);
      return {
        slug, name, category, chains, tvl_usd, change_7d, listed_at,
        token_status: 'pre-token' as const,
        watchlist: watchlist.has(slug),
        ...result,
        farm_steps: farmSteps(protocol),
      };
    })
    .sort((a, b) => b.implied_value_usd - a.implied_value_usd || compareSlug(a.slug, b.slug))
    .map((row, index) => ({ rank: index + 1, ...row }));

  const live = snapshot.protocols.filter((protocol) => !isPreToken(protocol) && protocol.category !== 'CEX')
    .sort((a, b) => (b.mcap_usd ?? 0) - (a.mcap_usd ?? 0) || b.tvl_usd - a.tvl_usd || compareSlug(a.slug, b.slug))
    .slice(0, 24)
    .map(({ slug, name, symbol, category, chains, tvl_usd, mcap_usd, change_7d }) => ({
      slug, name, symbol, category, chains, tvl_usd, mcap_usd, change_7d,
    }));

  return {
    board,
    radar: {
      as_of: snapshot.as_of,
      source: snapshot.source,
      floor_usd: snapshot.floor_usd,
      model_version: MODEL_VERSION,
      model: MODEL,
      global_multiple: market.overall,
      live_count: market.sample,
      watchlist_size: snapshot.watchlist.length,
      board_size: board.length,
      above_floor_size: board.filter((row) => row.tvl_usd >= snapshot.floor_usd).length,
      categories: [...new Set(board.map((row) => row.category ?? '(uncategorised)'))].sort(),
      chains: [...new Set(board.flatMap((row) => row.chains))].sort(),
      rows: board,
      live,
    },
  };
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function numberOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function stringOrNull(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

export function parseSnapshot(text: string): Snapshot {
  const raw: unknown = JSON.parse(text);
  if (!record(raw)) throw new Error('snapshot.json must contain an object');
  const { as_of, source, floor_usd, protocols, watchlist } = raw;
  if (typeof as_of !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(as_of) || !Number.isFinite(Date.parse(as_of))) {
    throw new Error('snapshot.json must contain an as_of date');
  }
  if (typeof source !== 'string') throw new Error('snapshot.json must contain a source');
  if (typeof floor_usd !== 'number' || !Number.isSafeInteger(floor_usd) || floor_usd <= 0) {
    throw new Error('snapshot.json must contain a positive floor_usd');
  }
  if (!Array.isArray(protocols)) throw new Error('snapshot.json must contain a protocols array');
  if (!Array.isArray(watchlist) || watchlist.some((slug) => typeof slug !== 'string')) {
    throw new Error('snapshot.json must contain a watchlist of slugs');
  }

  const normalized = protocols.map((protocol: unknown, index) => {
    if (!record(protocol) || typeof protocol.slug !== 'string' || typeof protocol.name !== 'string') {
      throw new Error(`snapshot protocol ${index} needs a slug and name`);
    }
    const tvl = numberOrNull(protocol.tvl_usd);
    if (tvl === null) throw new Error(`snapshot protocol ${protocol.slug} needs numeric TVL`);
    return {
      slug: protocol.slug,
      name: protocol.name,
      category: stringOrNull(protocol.category),
      chains: Array.isArray(protocol.chains) ? protocol.chains.filter((chain): chain is string => typeof chain === 'string') : [],
      tvl_usd: tvl,
      change_7d: numberOrNull(protocol.change_7d),
      mcap_usd: numberOrNull(protocol.mcap_usd),
      listed_at: stringOrNull(protocol.listed_at),
      gecko_id: stringOrNull(protocol.gecko_id),
      symbol: stringOrNull(protocol.symbol),
    };
  });

  return { as_of, source, floor_usd, protocols: normalized, watchlist };
}

type BoardRow = ReturnType<typeof buildRadar>['board'][number];

export function boardIssue(board: BoardRow[], snapshot: Snapshot): string | null {
  if (board.length < 100 || board.length > 4000) return `board contains ${board.length} rows (expected 100–4000)`;
  const slugs = new Set(board.map((row) => row.slug));
  if (slugs.size !== board.length) return 'board contains duplicate slugs';
  const known = new Set(snapshot.protocols.map((protocol) => protocol.slug));
  const missing = snapshot.watchlist.filter((slug) => !slugs.has(slug));
  if (missing.length) return `board is missing watchlist slugs: ${missing.join(', ')}`;
  if (board[0].implied_value_usd === board[board.length - 1].implied_value_usd) return 'board has no variation in implied value';

  for (const [index, row] of board.entries()) {
    const { slug, rank, implied_value_usd: value, farm_steps: steps } = row;
    if (!known.has(slug) || !row.name.trim()) return `invalid protocol row for ${slug}`;
    if (rank !== index + 1) return `invalid rank for ${slug}: ${rank}`;
    if (!Number.isSafeInteger(value) || value < 1 || value > 1e14) return `invalid implied value for ${slug}: ${value}`;
    const prior = board[index - 1];
    if (prior && (prior.implied_value_usd < value || (prior.implied_value_usd === value && prior.slug > slug))) {
      return `board is out of order at ${slug}`;
    }
    if (steps.length < 3 || steps.length > 12) return `invalid farm step count for ${slug}: ${steps.length}`;
    if (steps.some((step) => step.trim().length < 20 || step.trim().length > 600)) {
      return `invalid farm step length for ${slug}`;
    }
  }
  return null;
}

export function dataScript(radar: ReturnType<typeof buildRadar>['radar']): string {
  return `window.RADAR=${JSON.stringify(radar)};\n`;
}
