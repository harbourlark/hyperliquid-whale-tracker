import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { PerpAccountSummaryResponse, RestClient } from '@siebly/hyperliquid-api';
import { normaliseAddress } from './client.js';
import type { WatchlistEntry } from './watchlist.js';

export interface SnapshotPosition {
  address: string;
  label: string | null;
  dex: string;
  coin: string;
  signedSize: number;
  entryPx: number | null;
  price: number | null;
  notionalUsd: number;
  unrealisedPnl: number;
}

export interface SnapshotFailure {
  address: string;
  dex: string;
  error: string;
}

export interface ExposureSnapshot {
  version: 1;
  capturedAt: string;
  network: 'mainnet' | 'testnet';
  wallets: WatchlistEntry[];
  dexes: string[];
  positions: SnapshotPosition[];
  failures: SnapshotFailure[];
}

export interface MarketExposure {
  dex: string;
  coin: string;
  longWallets: number;
  shortWallets: number;
  longUsd: number;
  shortUsd: number;
  grossUsd: number;
  netUsd: number;
  netSize: number;
  unrealisedPnl: number;
  longSharePct: number | null;
}

export type ChangeType = 'opened' | 'closed' | 'increased' | 'decreased' | 'flipped';

export interface PositionChange {
  address: string;
  label: string | null;
  dex: string;
  coin: string;
  change: ChangeType;
  previousSize: number;
  currentSize: number;
  sizeChange: number;
  previousEntryPx: number | null;
  currentEntryPx: number | null;
  changeUsd: number;
}

export type ExposureClient = Pick<RestClient, 'getPerpAccountSummary'>;

function numeric(value: string | number | null | undefined): number | null {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

export function extractSnapshotPositions(
  wallet: WatchlistEntry,
  dex: string,
  summary: PerpAccountSummaryResponse,
): SnapshotPosition[] {
  const result: SnapshotPosition[] = [];
  for (const { position } of summary.assetPositions) {
    const size = numeric(position.szi);
    if (size === null) throw new Error('Invalid position size for ' + position.coin);
    if (size === 0) continue;
    const rawValue = numeric(position.positionValue);
    const entryPx = numeric(position.entryPx);
    const value = rawValue !== null ? Math.abs(rawValue) : entryPx !== null ? Math.abs(size * entryPx) : 0;
    result.push({
      address: wallet.address.toLowerCase(),
      label: wallet.label,
      dex,
      coin: position.coin,
      signedSize: size,
      entryPx,
      price: rawValue !== null ? value / Math.abs(size) : entryPx,
      notionalUsd: value,
      unrealisedPnl: numeric(position.unrealizedPnl) ?? 0,
    });
  }
  return result;
}

export async function captureExposure(
  client: ExposureClient,
  network: ExposureSnapshot['network'],
  wallets: WatchlistEntry[],
  dexes: string[],
): Promise<ExposureSnapshot> {
  const jobs = wallets.flatMap((wallet) => dexes.map((dex) => ({ wallet, dex })));
  const results: { positions: SnapshotPosition[]; failure?: SnapshotFailure }[] = new Array(jobs.length);
  let next = 0;
  async function worker(): Promise<void> {
    while (next < jobs.length) {
      const index = next++;
      const job = jobs[index];
      if (!job) break;
      try {
        const summary = await client.getPerpAccountSummary(
          job.dex ? { user: job.wallet.address, dex: job.dex } : { user: job.wallet.address },
        );
        results[index] = { positions: extractSnapshotPositions(job.wallet, job.dex, summary) };
      } catch (err: unknown) {
        results[index] = {
          positions: [],
          failure: {
            address: job.wallet.address.toLowerCase(),
            dex: job.dex,
            error: err instanceof Error ? err.message : String(err),
          },
        };
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(5, jobs.length) }, () => worker()));
  return {
    version: 1,
    capturedAt: new Date().toISOString(),
    network,
    wallets: wallets.map((w) => ({ address: w.address.toLowerCase(), label: w.label })),
    dexes: [...dexes],
    positions: results.flatMap((r) => r.positions),
    failures: results.flatMap((r) => (r.failure ? [r.failure] : [])),
  };
}

export function aggregateExposure(positions: SnapshotPosition[]): MarketExposure[] {
  const markets = new Map<string, MarketExposure>();
  for (const p of positions) {
    const key = JSON.stringify([p.dex, p.coin]);
    let m = markets.get(key);
    if (!m) {
      m = {
        dex: p.dex, coin: p.coin, longWallets: 0, shortWallets: 0,
        longUsd: 0, shortUsd: 0, grossUsd: 0, netUsd: 0, netSize: 0,
        unrealisedPnl: 0, longSharePct: null,
      };
      markets.set(key, m);
    }
    if (p.signedSize > 0) {
      m.longWallets += 1;
      m.longUsd += p.notionalUsd;
    } else if (p.signedSize < 0) {
      m.shortWallets += 1;
      m.shortUsd += p.notionalUsd;
    }
    m.grossUsd = m.longUsd + m.shortUsd;
    m.netUsd = m.longUsd - m.shortUsd;
    m.netSize += p.signedSize;
    m.unrealisedPnl += p.unrealisedPnl;
    m.longSharePct = m.grossUsd > 0 ? (m.longUsd / m.grossUsd) * 100 : null;
  }
  return [...markets.values()].sort((a, b) => b.grossUsd - a.grossUsd || a.coin.localeCompare(b.coin));
}

export function compareExposure(
  previous: ExposureSnapshot,
  current: ExposureSnapshot,
): { changes: PositionChange[]; skipped: { address: string; dex: string }[] } {
  if (previous.network !== current.network) {
    throw new Error('Cannot compare snapshots from different networks (' + previous.network + ' and ' + current.network + ')');
  }
  const unavailable = new Set(
    [...previous.failures, ...current.failures].map((f) => JSON.stringify([f.address.toLowerCase(), f.dex])),
  );
  const previousWallets = new Set(previous.wallets.map((w) => w.address.toLowerCase()));
  const currentWallets = new Set(current.wallets.map((w) => w.address.toLowerCase()));
  for (const p of [previous, current]) {
    for (const w of p.wallets) {
      for (const dex of new Set([...previous.dexes, ...current.dexes])) {
        const address = w.address.toLowerCase();
        if (
          !previousWallets.has(address) || !currentWallets.has(address) ||
          !previous.dexes.includes(dex) || !current.dexes.includes(dex)
        ) {
          unavailable.add(JSON.stringify([address, dex]));
        }
      }
    }
  }
  const keyOf = (p: SnapshotPosition): string => JSON.stringify([p.address.toLowerCase(), p.dex, p.coin]);
  const before = new Map(previous.positions.map((p) => [keyOf(p), p]));
  const after = new Map(current.positions.map((p) => [keyOf(p), p]));
  const changes: PositionChange[] = [];
  for (const key of new Set([...before.keys(), ...after.keys()])) {
    const a = before.get(key);
    const b = after.get(key);
    const p = b ?? a;
    if (!p || unavailable.has(JSON.stringify([p.address.toLowerCase(), p.dex]))) continue;
    const oldSize = a?.signedSize ?? 0;
    const newSize = b?.signedSize ?? 0;
    if (oldSize === newSize) continue;
    let change: ChangeType;
    if (oldSize === 0) change = 'opened';
    else if (newSize === 0) change = 'closed';
    else if (Math.sign(oldSize) !== Math.sign(newSize)) change = 'flipped';
    else change = Math.abs(newSize) > Math.abs(oldSize) ? 'increased' : 'decreased';
    const price = b?.price ?? a?.price ?? 0;
    changes.push({
      address: p.address.toLowerCase(),
      label: p.label ?? a?.label ?? null,
      dex: p.dex,
      coin: p.coin,
      change,
      previousSize: oldSize,
      currentSize: newSize,
      sizeChange: newSize - oldSize,
      previousEntryPx: a?.entryPx ?? null,
      currentEntryPx: b?.entryPx ?? null,
      changeUsd: Math.abs(newSize - oldSize) * price,
    });
  }
  changes.sort((a, b) => b.changeUsd - a.changeUsd || a.coin.localeCompare(b.coin));
  const skipped = [...unavailable].map((key) => {
    const [address, dex] = JSON.parse(key) as [string, string];
    return { address, dex };
  });
  return { changes, skipped };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): boolean {
  return typeof value === 'number' && Number.isFinite(value);
}

export function loadExposureSnapshot(file: string): ExposureSnapshot {
  let data: unknown;
  try {
    data = JSON.parse(readFileSync(file, 'utf8'));
  } catch (err: unknown) {
    throw new Error('Cannot read snapshot ' + file + ': ' + (err instanceof Error ? err.message : String(err)));
  }
  const invalid = (): never => {
    throw new Error(file + ' is not a valid whale exposure snapshot');
  };
  if (!isRecord(data)) return invalid();
  if (
    data.version !== 1 ||
    (data.network !== 'mainnet' && data.network !== 'testnet') ||
    typeof data.capturedAt !== 'string' ||
    !Array.isArray(data.wallets) || !Array.isArray(data.dexes) ||
    !Array.isArray(data.positions) || !Array.isArray(data.failures)
  ) return invalid();
  const validWallet = data.wallets.every((w: unknown) =>
    isRecord(w) && typeof w.address === 'string' && normaliseAddress(w.address) === w.address &&
    (w.label === null || typeof w.label === 'string'));
  const validDex = data.dexes.length > 0 && data.dexes.every((d: unknown) => typeof d === 'string');
  const validPosition = data.positions.every((p: unknown) =>
    isRecord(p) && typeof p.address === 'string' && typeof p.dex === 'string' &&
    typeof p.coin === 'string' && (p.label === null || typeof p.label === 'string') &&
    isFiniteNumber(p.signedSize) && isFiniteNumber(p.notionalUsd) && isFiniteNumber(p.unrealisedPnl) &&
    (p.price === null || isFiniteNumber(p.price)) && (p.entryPx === null || isFiniteNumber(p.entryPx)));
  const validFailure = data.failures.every((f: unknown) =>
    isRecord(f) && typeof f.address === 'string' && typeof f.dex === 'string' && typeof f.error === 'string');
  if (!validWallet || !validDex || !validPosition || !validFailure) return invalid();
  return data as unknown as ExposureSnapshot;
}

export function saveExposureSnapshot(file: string, snapshot: ExposureSnapshot): void {
  if (snapshot.failures.length > 0) {
    throw new Error('Cannot save an incomplete exposure snapshot');
  }
  mkdirSync(dirname(file), { recursive: true });
  const temp = file + '.' + randomUUID() + '.tmp';
  try {
    writeFileSync(temp, JSON.stringify(snapshot, null, 2) + '\n', { flag: 'wx' });
    renameSync(temp, file);
  } finally {
    rmSync(temp, { force: true });
  }
}
