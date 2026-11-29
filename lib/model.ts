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

const GAS_ESTIMATES = new Map([
  ['Ethereum', 'about $12 in gas on Ethereum mainnet'],
  ['Solana', 'under $1 in Solana fees'],
  ['Base', 'about $0.50 in gas on Base'],
  ['Arbitrum', 'about $0.50 in gas on Arbitrum'],
  ['Optimism', 'about $0.50 in gas on Optimism'],
  ['BSC', 'about $1 in gas on BSC'],
  ['Polygon', 'under $0.50 in gas on Polygon'],
  ['Avalanche', 'about $1 in gas on Avalanche'],
]);

function capitalFor(tvl: number): number {
  if (tvl >= 5_000_000_000) return 250;
  if (tvl >= 1_000_000_000) return 150;
  if (tvl >= 100_000_000) return 100;
  return 50;
}

function positionAction(protocol: SnapshotProtocol, budget: number, chain: string): string {
  const venue = `${protocol.name} on ${chain}`;
  const capital = `$${budget}`;
  const category = protocol.category?.toLowerCase() ?? '';
  if (/lend|cdp|collateral/.test(category)) {
    return `Supply ${capital} of USDC to ${venue}. Where borrowing is available, borrow a small amount against the deposit and repay it once`;
  }
  if (category === 'dexs' || category === 'leveraged farming') {
    return `Provide ${capital} of liquidity to a heavily used pool at ${venue}. For a two-asset pool, split the capital between the required assets and keep the LP position open`;
  }
  if (/perpetual|derivative|option/.test(category)) {
    return `Set aside ${capital} of USDC as margin at ${venue}, place a small hedged trade, then close it after a day and record the settlement`;
  }
  if (/curator|allocator/.test(category)) {
    return `Deposit ${capital} into a curated vault at ${venue} and retain the vault shares in the farming wallet`;
  }
  if (category.includes('yield')) {
    return `Deposit ${capital} into the main yield vault at ${venue} and hold the shares while yield accrues`;
  }
  if (category === 'indexes') {
    return `Choose a tracked index at ${venue}, allocate ${capital} to its index shares, and hold the shares in the farming wallet`;
  }
  if (category.includes('rwa')) {
    return `Use the official app for ${venue} to mint ${capital} of its yield-bearing asset and keep it in the farming wallet`;
  }
  if (category.includes('insurance')) {
    return `Use ${capital} to buy cover at ${venue} and keep the policy active through the planned hold`;
  }
  if (category.includes('prediction')) {
    return `Fund the wallet with ${capital} and place one position in a liquid market at ${venue}, then record its settlement`;
  }
  if (category.includes('stable')) {
    return `Mint or deposit ${capital} of the supported stable asset at ${venue} and hold the resulting balance`;
  }
  return `Use the official app for ${venue} to make a ${capital} deposit and keep the position open`;
}

export function farmSteps(protocol: SnapshotProtocol, age: number | null): string[] {
  const chain = protocol.chains[0] ?? 'its main chain';
  const capital = capitalFor(protocol.tvl_usd);
  const days = age ?? MODEL.unknown_age_days;
  const hold = days < 180 ? 60 : days < 365 ? 45 : 30;
  const gas = GAS_ESTIMATES.get(chain) ?? 'about $2 in gas';

  const steps = [
    [
      'Create a dedicated wallet, write its recovery phrase on paper, and keep it offline',
      'no transaction fee', '10 minutes',
    ],
    [
      positionAction(protocol, capital, chain),
      `$${capital} in capital plus ${gas}`, '15 minutes to set up',
    ],
    [
      `Once a week, repeat a supported action in the ${protocol.name} app on ${chain}, such as depositing, repaying a borrow, swapping, or voting`,
      `${gas} per week`, '10 minutes per week',
    ],
    [
      `Keep the main position or its receipt for ${hold} days to leave a record across multiple weekly snapshots`,
      `up to $${capital} committed`, `${hold} days`,
    ],
    [
      `Before withdrawing, check the points or rewards page in the official ${protocol.name} app. Use its published claim link and reject requests for a claim payment or recovery phrase`,
      'free to check', '10 minutes',
    ],
    [
      'Log the wallet address, dates, and transaction hashes for deposits, follow-ups, and withdrawals so you can reconcile the position',
      'no transaction fee', '5 minutes',
    ],
  ];

  return steps.map(([action, cost, time]) => {
    const suffix = `. Cost: ${cost}. Time: ${time}.`;
    const limit = 600 - suffix.length;
    const description = action.length > limit ? `${action.slice(0, limit - 1).trimEnd()}…` : action;
    return `${description}${suffix}`.trim();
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
        farm_steps: farmSteps(protocol, result.age_days),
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
