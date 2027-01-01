import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { FrontendOpenOrder, RestClient } from '@siebly/hyperliquid-api';
import type { WatchlistEntry } from './watchlist.js';

export type OrderMode = 'open' | 'history' | 'twap';
export type OrdersClient = Pick<RestClient, 'getFrontendOpenOrders' | 'getOrderHistory' | 'getTwapHistory' | 'getAllMids'>;

export interface OrderRow {
  wallet: string;
  label: string | null;
  dex: string;
  id: number | null;
  parentId: number | null;
  clientOrderId: string | null;
  coin: string;
  side: 'buy' | 'sell';
  orderType: string;
  status: string;
  time: string | null;
  limitPrice: number | null;
  triggerPrice: number | null;
  triggerCondition: string | null;
  originalSize: number | null;
  remainingSize: number | null;
  notional: number | null;
  executedNotional: number | null;
  reduceOnly: boolean;
  isTrigger: boolean;
  isPositionTpsl: boolean;
  tif: string | null;
  midPrice: number | null;
  distancePct: number | null;
}

export interface OrderFailure {
  wallet: string | null;
  dex: string | null;
  kind: 'orders' | 'prices';
  error: string;
}

export interface OrdersSnapshot {
  version: 1;
  capturedAt: string;
  network: 'mainnet' | 'testnet';
  wallets: WatchlistEntry[];
  dexes: string[];
  orders: OrderRow[];
}

export interface OrdersCapture {
  capturedAt: string;
  orders: OrderRow[];
  failures: OrderFailure[];
}

export interface OrderChange {
  change: 'added' | 'changed' | 'removed';
  wallet: string;
  label: string | null;
  dex: string;
  id: number | null;
  coin: string;
  side: 'buy' | 'sell';
  previousSize: number | null;
  currentSize: number | null;
  previousPrice: number | null;
  currentPrice: number | null;
  previousTriggerPrice: number | null;
  currentTriggerPrice: number | null;
  previousNotional: number | null;
  currentNotional: number | null;
}

function numeric(value: string | number | null | undefined): number | null {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function iso(value: number): string | null {
  // Some TWAP history entries use Unix seconds; orders use milliseconds.
  const ms = value > 0 && value < 100_000_000_000 ? value * 1000 : value;
  const date = new Date(ms);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

function errorText(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === 'string') return error;
  try {
    return JSON.stringify(error) ?? 'Unknown error';
  } catch {
    return 'Unknown error';
  }
}

export function dexOfCoin(coin: string): string {
  const colon = coin.indexOf(':');
  return colon > 0 ? coin.slice(0, colon).toLowerCase() : '';
}

async function parallel<T>(items: readonly T[], run: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const workers = Array.from({ length: Math.min(4, items.length) }, async () => {
    while (next < items.length) {
      const index = next++;
      const item = items[index];
      if (item !== undefined) await run(item);
    }
  });
  await Promise.all(workers);
}

function normaliseOrder(
  order: FrontendOpenOrder,
  wallet: WatchlistEntry,
  dex: string,
  status: string,
  time: number,
  parentId: number | null,
): OrderRow {
  const limitPrice = numeric(order.limitPx);
  const rawTrigger = numeric(order.triggerPx);
  const triggerPrice = order.isTrigger && rawTrigger !== null && rawTrigger > 0 ? rawTrigger : null;
  const originalSize = numeric(order.origSz);
  const remainingSize = numeric(order.sz);
  const price = triggerPrice ?? limitPrice;
  return {
    wallet: wallet.address,
    label: wallet.label,
    dex,
    id: order.oid,
    parentId,
    clientOrderId: order.cloid ?? null,
    coin: order.coin,
    side: order.side === 'B' ? 'buy' : 'sell',
    orderType: order.orderType,
    status,
    time: iso(time),
    limitPrice,
    triggerPrice,
    triggerCondition: order.isTrigger ? order.triggerCondition : null,
    originalSize,
    remainingSize,
    notional: remainingSize !== null && price !== null ? remainingSize * price : null,
    executedNotional: null,
    reduceOnly: order.reduceOnly,
    isTrigger: order.isTrigger,
    isPositionTpsl: order.isPositionTpsl,
    tif: order.tif ?? null,
    midPrice: null,
    distancePct: null,
  };
}

export async function captureOrders(
  client: OrdersClient,
  wallets: WatchlistEntry[],
  dexes: string[],
  mode: OrderMode,
  filterDexes = false,
): Promise<OrdersCapture> {
  const failures: OrderFailure[] = [];
  const tasks = mode === 'open'
    ? wallets.flatMap((wallet) => dexes.map((dex) => ({ wallet, dex })))
    : wallets.map((wallet) => ({ wallet, dex: '' }));
  const results: OrderRow[][] = tasks.map(() => []);
  let successful = 0;

  await parallel(tasks.map((task, index) => ({ ...task, index })), async ({ wallet, dex, index }) => {
    const rows: OrderRow[] = [];
    try {
      if (mode === 'open') {
        const orders = await client.getFrontendOpenOrders({ user: wallet.address, ...(dex ? { dex } : {}) });
        const seen = new Set<number>();
        const add = (order: FrontendOpenOrder, parent: number | null): void => {
          if (seen.has(order.oid)) return;
          seen.add(order.oid);
          rows.push(normaliseOrder(order, wallet, dex, 'open', order.timestamp, parent));
          for (const child of order.children ?? []) add(child, order.oid);
        };
        for (const order of orders) add(order, null);
      } else if (mode === 'history') {
        const history = await client.getOrderHistory({ user: wallet.address });
        const latest = new Map<number, typeof history[number]>();
        for (const entry of history) {
          const previous = latest.get(entry.order.oid);
          // The SDK returns newest status changes first; retain that order for equal timestamps.
          if (!previous || entry.statusTimestamp > previous.statusTimestamp) latest.set(entry.order.oid, entry);
        }
        for (const entry of latest.values()) {
          const row = normaliseOrder(entry.order, wallet, dexOfCoin(entry.order.coin), entry.status, entry.statusTimestamp, null);
          // Historical orders often have no remaining size, so value the original order.
          const price = row.triggerPrice ?? row.limitPrice;
          row.notional = row.originalSize !== null && price !== null ? row.originalSize * price : null;
          rows.push(row);
        }
      } else {
        const history = await client.getTwapHistory({ user: wallet.address });
        const latest = new Map<string, typeof history[number]>();
        const timestamp = (n: number): number => n > 0 && n < 100_000_000_000 ? n * 1000 : n;
        history.forEach((entry, index) => {
          const key = entry.twapId !== undefined
            ? String(entry.twapId)
            : JSON.stringify([entry.state.coin, entry.state.timestamp, entry.state.side, entry.state.sz]) || String(index);
          const previous = latest.get(key);
          if (!previous || timestamp(entry.time) > timestamp(previous.time)) latest.set(key, entry);
        });
        for (const entry of latest.values()) {
          const s = entry.state;
          const size = numeric(s.sz);
          const executed = numeric(s.executedSz);
          rows.push({
            wallet: wallet.address, label: wallet.label, dex: dexOfCoin(s.coin),
            id: entry.twapId ?? null, parentId: null, clientOrderId: null,
            coin: s.coin, side: s.side === 'B' ? 'buy' : 'sell', orderType: 'TWAP',
            status: entry.status.status, time: iso(entry.time),
            limitPrice: null, triggerPrice: null,
            triggerCondition: s.trigger
              ? (s.trigger.above ? 'Price above ' : 'Price below ') + s.trigger.px
              : null,
            originalSize: size,
            remainingSize: size !== null && executed !== null ? Math.max(0, size - executed) : null,
            notional: null,
            executedNotional: numeric(s.executedNtl),
            reduceOnly: s.reduceOnly, isTrigger: Boolean(s.trigger), isPositionTpsl: false,
            tif: null, midPrice: null, distancePct: null,
          });
        }
      }
      results[index] = mode !== 'open' && filterDexes ? rows.filter((r) => dexes.includes(r.dex)) : rows;
      successful++;
    } catch (error) {
      failures.push({ wallet: wallet.address, dex: mode === 'open' ? dex : null, kind: 'orders', error: errorText(error) });
    }
  });

  if (tasks.length && successful === 0) {
    throw new Error('All order requests failed: ' + (failures[0]?.error ?? 'unknown error'));
  }
  const orders = results.flat();
  const priceDexes = [...new Set(orders.map((o) => o.dex))];
  const prices = new Map<string, Record<string, string>>();
  await parallel(priceDexes, async (dex) => {
    try {
      prices.set(dex, await client.getAllMids(dex ? { dex } : {}));
    } catch (error) {
      failures.push({ wallet: null, dex, kind: 'prices', error: errorText(error) });
    }
  });
  for (const row of orders) {
    const mids = prices.get(row.dex);
    const mid = mids ? numeric(Object.hasOwn(mids, row.coin) ? mids[row.coin] : undefined) : null;
    row.midPrice = mid !== null && mid > 0 ? mid : null;
    const price = row.triggerPrice ?? row.limitPrice;
    if (row.midPrice !== null && price !== null && price > 0) {
      row.distancePct = (price - row.midPrice) / row.midPrice * 100;
    }
    if (mode === 'twap' && row.midPrice !== null && row.originalSize !== null) {
      row.notional = row.originalSize * row.midPrice;
    }
  }
  return { capturedAt: new Date().toISOString(), orders, failures };
}

export interface OrderSummary {
  coin: string;
  orders: number;
  wallets: number;
  buyNotional: number;
  sellNotional: number;
  triggerNotional: number;
  triggerOrders: number;
  imbalancePct: number | null;
  statuses: Record<string, number>;
}

export function summariseOrders(orders: OrderRow[]): OrderSummary[] {
  const groups = new Map<string, { summary: OrderSummary; wallets: Set<string> }>();
  for (const o of orders) {
    let group = groups.get(o.coin);
    if (!group) {
      group = {
        summary: {
          coin: o.coin, orders: 0, wallets: 0, buyNotional: 0, sellNotional: 0,
          triggerNotional: 0, triggerOrders: 0, imbalancePct: null, statuses: {},
        },
        wallets: new Set(),
      };
      groups.set(o.coin, group);
    }
    const s = group.summary;
    s.orders++;
    group.wallets.add(o.wallet);
    if (Object.hasOwn(s.statuses, o.status)) s.statuses[o.status] = (s.statuses[o.status] ?? 0) + 1;
    else Object.defineProperty(s.statuses, o.status, { value: 1, enumerable: true, writable: true, configurable: true });
    if (o.isTrigger) {
      s.triggerOrders++;
      s.triggerNotional += o.notional ?? 0;
    } else if (o.side === 'buy') s.buyNotional += o.notional ?? 0;
    else s.sellNotional += o.notional ?? 0;
  }
  return [...groups.values()].map(({ summary: s, wallets }) => {
    const total = s.buyNotional + s.sellNotional;
    return { ...s, wallets: wallets.size, imbalancePct: total > 0 ? (s.buyNotional - s.sellNotional) / total * 100 : null };
  }).sort((a, b) =>
    (b.buyNotional + b.sellNotional + b.triggerNotional) -
    (a.buyNotional + a.sellNotional + a.triggerNotional) || a.coin.localeCompare(b.coin));
}

export function compareOrders(
  previous: OrdersSnapshot,
  current: OrdersCapture,
): { changes: OrderChange[]; skipped: { wallet: string; dex: string }[] } {
  const scope = (wallet: string, dex: string): string => JSON.stringify([wallet, dex]);
  const skipped = current.failures.flatMap((f) =>
    f.kind === 'orders' && f.wallet !== null ? [{ wallet: f.wallet, dex: f.dex ?? '' }] : []);
  const unavailable = new Set(skipped.map((s) => scope(s.wallet, s.dex)));
  const key = (o: OrderRow): string => JSON.stringify([o.wallet, o.dex, o.id]);
  const before = new Map(previous.orders.map((o) => [key(o), o]));
  const after = new Map(current.orders.map((o) => [key(o), o]));
  const changes: OrderChange[] = [];
  for (const k of new Set([...before.keys(), ...after.keys()])) {
    const a = before.get(k);
    const b = after.get(k);
    const row = b ?? a;
    if (!row || unavailable.has(scope(row.wallet, row.dex))) continue;
    let change: OrderChange['change'];
    if (!a) change = 'added';
    else if (!b) change = 'removed';
    else if (
      a.remainingSize !== b.remainingSize || a.limitPrice !== b.limitPrice ||
      a.triggerPrice !== b.triggerPrice || a.triggerCondition !== b.triggerCondition ||
      a.side !== b.side || a.orderType !== b.orderType || a.reduceOnly !== b.reduceOnly
    ) change = 'changed';
    else continue;
    changes.push({
      change, wallet: row.wallet, label: row.label, dex: row.dex, id: row.id,
      coin: row.coin, side: row.side,
      previousSize: a?.remainingSize ?? null, currentSize: b?.remainingSize ?? null,
      previousPrice: a?.limitPrice ?? null, currentPrice: b?.limitPrice ?? null,
      previousTriggerPrice: a?.triggerPrice ?? null, currentTriggerPrice: b?.triggerPrice ?? null,
      previousNotional: a?.notional ?? null, currentNotional: b?.notional ?? null,
    });
  }
  return { changes, skipped };
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

export function loadOrdersSnapshot(file: string): OrdersSnapshot {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    throw new Error('Cannot read orders snapshot: ' + file);
  }
  const bad = (): never => { throw new Error('Invalid orders snapshot: ' + file); };
  if (!isObject(raw) || raw.version !== 1 || typeof raw.capturedAt !== 'string' ||
      (raw.network !== 'mainnet' && raw.network !== 'testnet') ||
      !Array.isArray(raw.wallets) || !Array.isArray(raw.dexes) || !Array.isArray(raw.orders)) return bad();
  for (const w of raw.wallets) {
    if (!isObject(w) || typeof w.address !== 'string' || !/^0x[0-9a-f]{40}$/.test(w.address) ||
        !(w.label === null || typeof w.label === 'string')) return bad();
  }
  if (!raw.dexes.every((d) => typeof d === 'string')) return bad();
  for (const o of raw.orders) {
    if (!isObject(o) || typeof o.wallet !== 'string' || typeof o.dex !== 'string' ||
        typeof o.coin !== 'string' || (o.side !== 'buy' && o.side !== 'sell') ||
        typeof o.id !== 'number') return bad();
    for (const field of ['remainingSize', 'limitPrice', 'triggerPrice', 'notional']) {
      const value = o[field];
      if (!(value === null || (typeof value === 'number' && Number.isFinite(value)))) return bad();
    }
  }
  return raw as unknown as OrdersSnapshot;
}

export function saveOrdersSnapshot(file: string, snapshot: OrdersSnapshot): void {
  mkdirSync(dirname(file), { recursive: true });
  const temp = file + '.' + randomUUID() + '.tmp';
  writeFileSync(temp, JSON.stringify(snapshot, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
  renameSync(temp, file);
}
