import { existsSync, realpathSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import type { ExposureOptions } from '../args.js';
import { createRestClient, networkLabel, parseAddressList } from '../client.js';
import { resolveExportFormat, StructuredExporter } from '../export.js';
import {
  aggregateExposure,
  captureExposure,
  compareExposure,
  loadExposureSnapshot,
  saveExposureSnapshot,
  type PositionChange,
} from '../exposure.js';
import { fetchLeaderboardWhales } from '../leaderboard.js';
import { formatCompactUsd, formatPercent, formatSize, shortAddress } from '../format.js';
import { renderTable } from '../table.js';
import { loadWatchlistFile, mergeWatchlists, type WatchlistEntry } from '../watchlist.js';

function canonicalPath(file: string): string {
  const absolute = resolve(file);
  if (existsSync(absolute)) return realpathSync(absolute);
  const dir = dirname(absolute);
  return join(existsSync(dir) ? realpathSync(dir) : dir, basename(absolute));
}

function signedSize(value: number): string {
  if (value === 0) return '0';
  return (value < 0 ? '-' : '') + formatSize(Math.abs(value));
}

function csvSafe(value: string | null): string | null {
  if (value !== null && /^[=+\-@\t\r]/.test(value)) return "'" + value;
  return value;
}

export async function runExposure(options: ExposureOptions): Promise<void> {
  const network = networkLabel(options.testnet);
  const client = createRestClient(options.testnet);
  const previous = options.snapshot && existsSync(options.snapshot)
    ? loadExposureSnapshot(options.snapshot)
    : undefined;

  if (previous) {
    if (previous.network !== network) {
      throw new Error('Snapshot ' + options.snapshot + ' is for ' + previous.network + ', but this run uses ' + network);
    }
    if (options.selectionProvided) {
      throw new Error('An existing snapshot reuses its wallets and perpetual DEXs. Omit selection options or use a new --snapshot file.');
    }
  } else if (options.update) {
    throw new Error('--update requires --snapshot pointing to an existing exposure snapshot');
  }

  if (options.format && !options.out) throw new Error('--format requires --out');
  if (options.out && canonicalPath(options.out) === (options.snapshot ? canonicalPath(options.snapshot) : '')) {
    throw new Error('--out and --snapshot must be different files');
  }
  if (options.out && options.walletsFile && canonicalPath(options.out) === canonicalPath(options.walletsFile)) {
    throw new Error('--out must not overwrite the wallets file');
  }
  if (!previous && options.snapshot && options.walletsFile &&
      canonicalPath(options.snapshot) === canonicalPath(options.walletsFile)) {
    throw new Error('--snapshot must not overwrite the wallets file');
  }

  if (options.exportData === 'changes' && (!previous || !options.out)) {
    throw new Error('--export changes requires --out and an existing --snapshot');
  }

  let wallets: WatchlistEntry[];
  let dexes: string[];
  if (previous) {
    wallets = previous.wallets;
    dexes = previous.dexes;
  } else {
    const lists: WatchlistEntry[][] = [];
    if (options.walletsFile) lists.push(loadWatchlistFile(options.walletsFile));
    if (options.addresses?.length) {
      lists.push(parseAddressList(options.addresses.join(',')).map((address) => ({ address, label: null })));
    }
    if (lists.length) {
      wallets = mergeWatchlists(...lists);
    } else {
      const { whales } = await fetchLeaderboardWhales(options.testnet, options.window, {
        minAccountValue: options.minAccountValue,
        sort: options.sortWallets,
        limit: options.top,
      });
      wallets = whales.map((w) => ({ address: w.address, label: w.displayName }));
    }

    dexes = [''];
    if (options.allDexes || options.dexes.length) {
      const available = (await client.getPerpDexs()).flatMap((d) => (d ? [d.name] : []));
      if (options.allDexes) {
        dexes = ['', ...available];
      } else {
        for (const dex of options.dexes) {
          if (!available.includes(dex)) {
            throw new Error('Unknown perpetual DEX: ' + dex + '. Available HIP-3 DEXs: ' + available.join(', '));
          }
        }
        dexes = [...new Set(options.dexes)];
      }
    }
  }

  const current = await captureExposure(client, network, wallets, dexes);
  if (current.failures.length && current.failures.length === wallets.length * dexes.length) {
    throw new Error('All position requests failed: ' + (current.failures[0]?.error ?? 'unknown error'));
  }
  const coinFilter = new Set(options.coins.map((c) => c.toLowerCase()));
  const matches = (p: { coin: string }): boolean => coinFilter.size === 0 || coinFilter.has(p.coin.toLowerCase());
  const positions = current.positions.filter(matches);
  const markets = aggregateExposure(positions).filter((m) => m.grossUsd >= options.minUsd);
  const comparison = previous ? compareExposure(previous, current) : undefined;
  const changes: PositionChange[] = (comparison?.changes ?? [])
    .filter((c) => matches(c) && c.changeUsd >= options.minUsd);

  let snapshotStatus: 'none' | 'created' | 'retained' | 'updated' = previous ? 'retained' : 'none';
  if (options.snapshot && (!previous || options.update)) {
    if (current.failures.length === 0) {
      saveExposureSnapshot(options.snapshot, current);
      snapshotStatus = previous ? 'updated' : 'created';
    }
  }

  const totals = {
    longUsd: markets.reduce((s, m) => s + m.longUsd, 0),
    shortUsd: markets.reduce((s, m) => s + m.shortUsd, 0),
    grossUsd: markets.reduce((s, m) => s + m.grossUsd, 0),
    netUsd: markets.reduce((s, m) => s + m.netUsd, 0),
    unrealisedPnl: markets.reduce((s, m) => s + m.unrealisedPnl, 0),
  };
  const shownMarkets = markets.slice(0, options.limit);
  const shownChanges = changes.slice(0, options.limit);

  let exported = 0;
  if (options.out) {
    const useChanges = options.exportData === 'changes';
    if (useChanges && !previous) throw new Error('--export changes requires an existing --snapshot');
    const columns = useChanges
      ? ['capturedAt', 'network', 'address', 'label', 'dex', 'coin', 'change', 'previousSize', 'currentSize', 'sizeChange', 'previousEntryPx', 'currentEntryPx', 'changeUsd']
      : ['capturedAt', 'network', 'address', 'label', 'dex', 'coin', 'signedSize', 'entryPx', 'price', 'notionalUsd', 'unrealisedPnl'];
    const format = resolveExportFormat(options.out, options.format);
    const exporter = new StructuredExporter(options.out, format, columns);
    const rows = useChanges ? changes : positions.filter((p) => p.notionalUsd >= options.minUsd);
    for (const row of rows) {
      exporter.append({
        capturedAt: current.capturedAt,
        network,
        ...row,
        label: format === 'csv' ? csvSafe(row.label) : row.label,
      });
    }
    exported = exporter.count;
  }

  const complete = current.failures.length === 0 && !(comparison?.skipped.length);
  if (!complete) process.exitCode = 2;

  if (options.json) {
    console.log(JSON.stringify({
      capturedAt: current.capturedAt,
      previousCapturedAt: previous?.capturedAt ?? null,
      network,
      complete,
      walletsScanned: wallets.length,
      dexes,
      totals,
      markets: shownMarkets,
      marketCount: markets.length,
      ...(comparison ? {
        changes: shownChanges,
        changeCount: changes.length,
        skipped: comparison.skipped,
      } : {}),
      failures: current.failures,
      snapshot: options.snapshot ? { file: options.snapshot, status: snapshotStatus } : null,
      ...(options.out ? { export: { file: options.out, records: exported } } : {}),
    }, null, 2));
    return;
  }

  console.log('Hyperliquid whale exposure (' + network + ', ' + wallets.length + ' wallets, ' +
    dexes.map((d) => d || 'default').join(', ') + ')');
  console.log('Long: ' + formatCompactUsd(totals.longUsd) + '  |  Short: ' + formatCompactUsd(totals.shortUsd) +
    '  |  Net: ' + formatCompactUsd(totals.netUsd) + '  |  Unrealised PnL: ' + formatCompactUsd(totals.unrealisedPnl));
  console.log('');
  if (shownMarkets.length) {
    console.log(renderTable(
      [
        { header: 'Market' }, { header: 'Longs', align: 'right' }, { header: 'Shorts', align: 'right' },
        { header: 'Long USD', align: 'right' }, { header: 'Short USD', align: 'right' },
        { header: 'Net USD', align: 'right' }, { header: 'Long share', align: 'right' },
        { header: 'uPnL', align: 'right' },
      ],
      shownMarkets.map((m) => [
        m.coin, String(m.longWallets), String(m.shortWallets), formatCompactUsd(m.longUsd),
        formatCompactUsd(m.shortUsd), formatCompactUsd(m.netUsd),
        m.longSharePct === null ? '-' : formatPercent(m.longSharePct), formatCompactUsd(m.unrealisedPnl),
      ]),
    ));
    if (markets.length > shownMarkets.length) console.log('Showing ' + shownMarkets.length + ' of ' + markets.length + ' markets.');
  } else {
    console.log('No open positions matched the filters.');
  }

  if (comparison && previous) {
    console.log('');
    console.log('Position changes since ' + previous.capturedAt + ' (' + changes.length + '):');
    if (shownChanges.length) {
      console.log(renderTable(
        [
          { header: 'Wallet' }, { header: 'Market' }, { header: 'Change' },
          { header: 'Previous', align: 'right' }, { header: 'Current', align: 'right' },
          { header: 'Change USD', align: 'right' },
        ],
        shownChanges.map((c) => [
          c.label ? c.label.slice(0, 14) + ' (' + shortAddress(c.address) + ')' : shortAddress(c.address),
          c.coin, c.change, signedSize(c.previousSize), signedSize(c.currentSize), formatCompactUsd(c.changeUsd),
        ]),
      ));
      if (changes.length > shownChanges.length) console.log('Showing ' + shownChanges.length + ' of ' + changes.length + ' changes.');
    } else {
      console.log('No position changes matched the filters.');
    }
  }

  for (const f of current.failures) {
    console.error('Warning: could not read ' + f.address + ' on ' + (f.dex || 'default') + ': ' + f.error);
  }
  if (comparison?.skipped.length) {
    console.error('Warning: skipped comparisons for ' + comparison.skipped.length + ' unavailable wallet and DEX combination(s).');
  }
  if (options.snapshot) {
    console.log('');
    console.log('Snapshot ' + options.snapshot + ': ' + snapshotStatus + '.');
  } 
  if (options.out) console.log('Exported ' + exported + ' record(s) -> ' + options.out);
}
