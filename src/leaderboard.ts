/**
 * Public leaderboard parsing, filtering, and sorting for Hyperliquid whale wallets.
 */

export type LeaderboardWindow = 'day' | 'week' | 'month' | 'allTime';
export type LeaderboardSort = 'account-value' | 'pnl' | 'roi' | 'volume';

export interface WhaleLeaderboardEntry {
  address: string;
  displayName: string | null;
  window: LeaderboardWindow;
  accountValue: number;
  pnl: number;
  roi: number | null;
  volume: number | null;
}

export interface LeaderboardFilter {
  minAccountValue?: number;
  sort: LeaderboardSort;
  limit: number;
}

interface RawWindowStats {
  pnl?: string | number;
  roi?: string | number;
  vlm?: string | number;
}

interface RawLeaderboardRow {
  ethAddress?: unknown;
  accountValue?: unknown;
  displayName?: unknown;
  windowPerformances?: unknown;
}

function toFiniteNumber(value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function isAddress(value: unknown): value is string {
  return typeof value === 'string' && /^0x[0-9a-fA-F]{40}$/.test(value.trim());
}

function cleanName(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function leaderboardStatsUrl(testnet: boolean): string {
  const network = testnet ? 'Testnet' : 'Mainnet';
  return 'https://stats-data.hyperliquid.xyz/' + network + '/leaderboard';
}

export function parseLeaderboardPayload(raw: unknown, window: LeaderboardWindow): WhaleLeaderboardEntry[] {
  if (!raw || typeof raw !== 'object') {
    throw new Error('Unexpected leaderboard payload: expected a JSON object');
  }
  const rows = (raw as { leaderboardRows?: unknown }).leaderboardRows;
  if (!Array.isArray(rows)) {
    throw new Error('Unexpected leaderboard payload: missing leaderboardRows array');
  }

  const entries: WhaleLeaderboardEntry[] = [];
  for (const item of rows) {
    if (!item || typeof item !== 'object') {
      continue;
    }
    const row = item as RawLeaderboardRow;
    if (!isAddress(row.ethAddress)) {
      continue;
    }
    const accountValue = toFiniteNumber(row.accountValue);
    if (accountValue === null) {
      continue;
    }
    let stats: RawWindowStats | undefined;
    if (Array.isArray(row.windowPerformances)) {
      for (const pair of row.windowPerformances) {
        if (Array.isArray(pair) && pair[0] === window && pair[1] && typeof pair[1] === 'object') {
          stats = pair[1] as RawWindowStats;
          break;
        }
      }
    }
    const pnl = toFiniteNumber(stats?.pnl);
    if (pnl === null) {
      continue;
    }
    entries.push({
      address: row.ethAddress.trim().toLowerCase(),
      displayName: cleanName(row.displayName),
      window,
      accountValue,
      pnl,
      roi: toFiniteNumber(stats?.roi),
      volume: toFiniteNumber(stats?.vlm),
    });
  }
  return entries;
}

function metricValue(entry: WhaleLeaderboardEntry, sort: LeaderboardSort): number | null {
  switch (sort) {
    case 'account-value':
      return entry.accountValue;
    case 'pnl':
      return entry.pnl;
    case 'roi':
      return entry.roi;
    case 'volume':
      return entry.volume;
  }
}

export function filterAndSortLeaderboard(
  entries: WhaleLeaderboardEntry[],
  filter: LeaderboardFilter,
): WhaleLeaderboardEntry[] {
  const minValue = filter.minAccountValue ?? 0;
  const matched = entries.filter((entry) => entry.accountValue >= minValue);
  matched.sort((a, b) => {
    const av = metricValue(a, filter.sort);
    const bv = metricValue(b, filter.sort);
    if (av === null && bv === null) {
      return b.accountValue - a.accountValue;
    }
    if (av === null) {
      return 1;
    }
    if (bv === null) {
      return -1;
    }
    if (bv !== av) {
      return bv - av;
    }
    return b.accountValue - a.accountValue;
  });
  return matched.slice(0, filter.limit);
}

export async function fetchLeaderboardWhales(
  testnet: boolean,
  window: LeaderboardWindow,
  filter: LeaderboardFilter,
): Promise<{ totalMatched: number; whales: WhaleLeaderboardEntry[] }> {
  const url = leaderboardStatsUrl(testnet);
  const response = await fetch(url, {
    headers: { accept: 'application/json' },
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) {
    throw new Error('Failed to load leaderboard from ' + url + ' (HTTP ' + response.status + ')');
  }
  const raw: unknown = await response.json();
  const parsed = parseLeaderboardPayload(raw, window);
  const whales = filterAndSortLeaderboard(parsed, filter);
  return { totalMatched: parsed.length, whales };
}
