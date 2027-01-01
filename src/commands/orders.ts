import { existsSync, realpathSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { createRestClient, networkLabel } from '../client.js';
import { resolveExportFormat, StructuredExporter } from '../export.js';
import { formatCompactUsd, formatPercent, formatPrice, formatSize, shortAddress } from '../format.js';
import { fetchLeaderboardWhales } from '../leaderboard.js';
import type { OrdersOptions } from '../order-options.js';
import {
  captureOrders, compareOrders, loadOrdersSnapshot, saveOrdersSnapshot, summariseOrders,
  type OrderRow,
} from '../orders.js';
import { renderTable } from '../table.js';
import { loadWatchlistFile, mergeWatchlists, type WatchlistEntry } from '../watchlist.js';

function canonicalPath(file: string): string {
  const absolute = resolve(file);
  if (existsSync(absolute)) return realpathSync(absolute);
  const dir = dirname(absolute);
  return join(existsSync(dir) ? realpathSync(dir) : dir, basename(absolute));
}

const orderColumns: (keyof OrderRow)[] = [
  'wallet', 'label', 'dex', 'id', 'parentId', 'clientOrderId', 'coin', 'side', 'orderType',
  'status', 'time', 'limitPrice', 'triggerPrice', 'triggerCondition', 'originalSize',
  'remainingSize', 'notional', 'executedNotional', 'reduceOnly', 'isTrigger',
  'isPositionTpsl', 'tif', 'midPrice', 'distancePct',
];
const changeColumns = [
  'change', 'wallet', 'label', 'dex', 'id', 'coin', 'side', 'previousSize', 'currentSize',
  'previousPrice', 'currentPrice', 'previousTriggerPrice', 'currentTriggerPrice',
  'previousNotional', 'currentNotional',
];

function walletName(wallet: string, label: string | null): string {
  return label ? label.slice(0, 16) + ' (' + shortAddress(wallet) + ')' : shortAddress(wallet);
}

export async function runOrders(options: OrdersOptions): Promise<void> {
  const network = networkLabel(options.testnet);
  const previous = options.snapshot && existsSync(options.snapshot)
    ? loadOrdersSnapshot(options.snapshot)
    : undefined;
  if (previous) {
    if (previous.network !== network) {
      throw new Error('Snapshot ' + options.snapshot + ' is for ' + previous.network + ', but this run uses ' + network);
    }
    if (options.selectionProvided) {
      throw new Error('An existing snapshot reuses its wallets and perpetual DEXs. Omit selection options or use a new --snapshot file.');
    }
  } else if (options.update || options.exportData === 'changes') {
    throw new Error('--update and --export changes require an existing --snapshot');
  }

  const files = [options.snapshot, options.out, options.walletsFile].filter((f): f is string => f !== undefined);
  if (new Set(files.map(canonicalPath)).size !== files.length) {
    throw new Error('--snapshot, --out and --wallets-file must use different files');
  }
  if (options.out && existsSync(options.out)) throw new Error('Export file already exists: ' + options.out);

  const client = createRestClient(options.testnet);
  let wallets: WatchlistEntry[];
  let dexes: string[];
  let filterDexes = options.allDexes || options.dexes.length > 0;
  if (previous) {
    wallets = previous.wallets;
    dexes = previous.dexes;
    filterDexes = true;
  } else {
    const entries: WatchlistEntry[] = options.addresses.map((address) => ({ address, label: null }));
    if (options.walletsFile) entries.push(...loadWatchlistFile(options.walletsFile));
    if (entries.length) {
      wallets = mergeWatchlists(entries);
    } else if (process.env.HYPERLIQUID_WHALE_ADDRESS && !options.selectionProvided) {
      wallets = mergeWatchlists([{ address: process.env.HYPERLIQUID_WHALE_ADDRESS, label: null }]);
    } else {
      const { whales } = await fetchLeaderboardWhales(options.testnet, 'month', {
        minAccountValue: 100_000, sort: 'account-value', limit: options.top,
      });
      wallets = whales.map((w) => ({ address: w.address, label: w.displayName }));
    }
    dexes = [''];
    if (filterDexes) {
      const available = (await client.getPerpDexs()).flatMap((d) => (d ? [d.name] : []));
      if (options.allDexes) {
        dexes = ['', ...available];
      } else {
        dexes = options.dexes.map((d) => {
          if (d === 'default') return '';
          if (!available.includes(d)) {
            throw new Error('Unknown perpetual DEX: ' + d + '. Available HIP-3 DEXs: ' + available.join(', '));
          }
          return d;
        });
      }
    }
  }
  if (wallets.length > 50) throw new Error('The orders command supports up to 50 wallets');
  if (!wallets.length) throw new Error('No wallets found');

  const current = await captureOrders(client, wallets, dexes, options.mode, filterDexes);
  const coins = new Set(options.coins);
  const coinMatch = (coin: string): boolean => coins.size === 0 || coins.has(coin.toLowerCase());
  const filtered = current.orders.filter((o) =>
    coinMatch(o.coin) &&
    (!options.side || o.side === options.side) &&
    (!options.statuses.length || options.statuses.includes(o.status)) &&
    (options.minUsd === 0 || (o.notional !== null && o.notional >= options.minUsd)));
  filtered.sort((a, b) => {
    if (options.sort === 'recent') {
      return (b.time ?? '').localeCompare(a.time ?? '') || (b.id ?? 0) - (a.id ?? 0);
    }
    if (options.sort === 'distance') {
      const da = a.distancePct === null ? Infinity : Math.abs(a.distancePct);
      const db = b.distancePct === null ? Infinity : Math.abs(b.distancePct);
      return da === db ? (b.notional ?? 0) - (a.notional ?? 0) : da - db;
    }
    return (b.notional ?? -1) - (a.notional ?? -1);
  });
  const summary = summariseOrders(filtered);
  const comparison = previous ? compareOrders(previous, current) : undefined;
  const changes = (comparison?.changes ?? []).filter((c) =>
    coinMatch(c.coin) && (!options.side || c.side === options.side) &&
    (options.minUsd === 0 || Math.max(c.previousNotional ?? 0, c.currentNotional ?? 0) >= options.minUsd));
  const complete = current.failures.length === 0;
  let snapshotStatus: 'none' | 'created' | 'retained' | 'updated' = previous ? 'retained' : 'none';
  if (options.snapshot && (!previous || options.update) && !current.failures.some((f) => f.kind === 'orders')) {
    saveOrdersSnapshot(options.snapshot, {
      version: 1, capturedAt: current.capturedAt, network, wallets, dexes, orders: current.orders,
    });
    snapshotStatus = previous ? 'updated' : 'created';
  }

  let exported = 0;
  if (options.out) {
    const useChanges = options.exportData === 'changes';
    const format = resolveExportFormat(options.out, options.format);
    const exporter = new StructuredExporter(options.out, format,
      ['capturedAt', 'network', ...(useChanges ? [] : ['mode']), ...(useChanges ? changeColumns : orderColumns)]);
    const rows: Record<string, unknown>[] = useChanges
      ? changes.map((c) => ({ ...c }))
      : filtered.map((o) => ({ ...o }));
    for (const row of rows) {
      const record: Record<string, unknown> = {
        capturedAt: current.capturedAt, network,
        ...(useChanges ? {} : { mode: options.mode }),
        ...row,
      };
      if (format === 'csv') {
        for (const [key, value] of Object.entries(record)) {
          if (typeof value === 'string' && /^[=+\-@\t\r]/.test(value)) record[key] = "'" + value;
        }
      }
      exporter.append(record);
    }
    exported = exporter.count;
  }
  if (!complete) process.exitCode = 2;
  const shown = filtered.slice(0, options.limit);
  const shownChanges = changes.slice(0, options.limit);

  if (options.json) {
    console.log(JSON.stringify({
      capturedAt: current.capturedAt,
      previousCapturedAt: previous?.capturedAt ?? null,
      network, mode: options.mode, complete, wallets,
      dexes: options.mode === 'open' || filterDexes ? dexes : ['all'],
      orderCount: filtered.length,
      orders: shown,
      summary,
      ...(comparison ? { changeCount: changes.length, changes: shownChanges, skipped: comparison.skipped } : {}),
      failures: current.failures,
      snapshot: options.snapshot ? { file: options.snapshot, status: snapshotStatus } : null,
      ...(options.out ? { export: { file: options.out, records: exported } } : {}),
    }, null, 2));
    return;
  }

  console.log('Hyperliquid wallet orders (' + options.mode + ', ' + network + ', ' + wallets.length + ' wallets)');
  if (shown.length) {
    console.log(renderTable(
      [
        { header: 'Wallet' }, { header: 'Coin' }, { header: 'Side' }, { header: 'Type' },
        { header: 'Status' }, { header: 'Order ID', align: 'right' },
        { header: 'Remaining', align: 'right' }, { header: 'Limit', align: 'right' },
        { header: 'Trigger', align: 'right' }, { header: 'Notional', align: 'right' },
        { header: 'From mid', align: 'right' },
      ],
      shown.map((o) => [
        walletName(o.wallet, o.label), o.coin, o.side, o.orderType, o.status,
        o.id === null ? '-' : String(o.id),
        o.remainingSize === null ? '-' : formatSize(o.remainingSize),
        formatPrice(o.limitPrice), formatPrice(o.triggerPrice),
        o.notional === null ? '-' : formatCompactUsd(o.notional),
        o.distancePct === null ? '-' : formatPercent(o.distancePct),
      ]),
    ));
    if (filtered.length > shown.length) console.log('Showing ' + shown.length + ' of ' + filtered.length + ' orders.');
    console.log('');
    console.log(renderTable(
      [
        { header: 'Coin' }, { header: 'Orders', align: 'right' }, { header: 'Wallets', align: 'right' },
        { header: 'Buy', align: 'right' }, { header: 'Sell', align: 'right' },
        { header: 'Triggers', align: 'right' }, { header: 'Trigger value', align: 'right' },
      ],
      summary.slice(0, options.limit).map((s) => [
        s.coin, String(s.orders), String(s.wallets), formatCompactUsd(s.buyNotional),
        formatCompactUsd(s.sellNotional), String(s.triggerOrders), formatCompactUsd(s.triggerNotional),
      ]),
    ));
    if (summary.length > options.limit) console.log('Showing ' + options.limit + ' of ' + summary.length + ' markets.');
  } else {
    console.log('No orders matched the filters.');
  }

  if (comparison && previous) {
    console.log('');
    console.log('Order changes since ' + previous.capturedAt + ' (' + changes.length + '):');
    if (shownChanges.length) {
      console.log(renderTable(
        [
          { header: 'Change' }, { header: 'Wallet' }, { header: 'Coin' }, { header: 'Side' },
          { header: 'Order ID', align: 'right' }, { header: 'Previous size', align: 'right' },
          { header: 'Current size', align: 'right' }, { header: 'Limit', align: 'right' },
        ],
        shownChanges.map((c) => [
          c.change, walletName(c.wallet, c.label), c.coin, c.side, String(c.id ?? '-'),
          c.previousSize === null ? '-' : formatSize(c.previousSize),
          c.currentSize === null ? '-' : formatSize(c.currentSize),
          formatPrice(c.currentPrice ?? c.previousPrice),
        ]),
      ));
      if (changes.length > shownChanges.length) console.log('Showing ' + shownChanges.length + ' of ' + changes.length + ' changes.');
    }
  }
  for (const f of current.failures) {
    console.error('Warning: could not read ' + f.kind +
      (f.wallet ? ' for ' + f.wallet : '') +
      (f.dex !== null ? ' on ' + (f.dex || 'default') : '') + ': ' + f.error);
  }
  if (options.snapshot) console.log('Snapshot ' + options.snapshot + ': ' + snapshotStatus + '.');
  if (options.out) console.log('Exported ' + exported + ' records to ' + options.out);
}
