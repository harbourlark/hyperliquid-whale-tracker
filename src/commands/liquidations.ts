import type { LiquidationsOptions } from '../args.js';
import { createRestClient, networkLabel, parseAddressList } from '../client.js';
import { resolveExportFormat, StructuredExporter } from '../export.js';
import { formatCompactUsd, formatPercent, formatPrice, shortAddress } from '../format.js';
import { fetchLeaderboardWhales } from '../leaderboard.js';
import { extractPositionRisks, rankLiquidationRisks, type WhalePositionRisk } from '../positions.js';
import { renderTable, type Column } from '../table.js';
import { loadWatchlistFile, mergeWatchlists, type WatchlistEntry } from '../watchlist.js';

export const LIQUIDATIONS_EXPORT_COLUMNS = [
  'capturedAt',
  'network',
  'address',
  'label',
  'coin',
  'side',
  'size',
  'entryPx',
  'markPx',
  'liquidationPx',
  'distanceToLiqPct',
  'notionalUsd',
  'unrealisedPnl',
  'marginUsed',
  'leverage',
  'leverageType',
] as const;

async function runWithConcurrency<T, R>(
  items: T[],
  concurrency: number,
  worker: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = [];
  for (let i = 0; i < items.length; i += concurrency) {
    const chunk = items.slice(i, i + concurrency);
    const settled = await Promise.all(chunk.map((item) => worker(item)));
    results.push(...settled);
  }
  return results;
}

export async function runLiquidations(options: LiquidationsOptions): Promise<void> {
  const network = networkLabel(options.testnet);
  const client = createRestClient(options.testnet);

  const explicitLists: WatchlistEntry[][] = [];
  if (options.walletsFile) {
    explicitLists.push(loadWatchlistFile(options.walletsFile));
  }
  if (options.addresses && options.addresses.length > 0) {
    explicitLists.push(
      parseAddressList(options.addresses.join(',')).map((address) => ({
        address,
        label: null,
      })),
    );
  }

  let targets: WatchlistEntry[];
  if (explicitLists.length > 0) {
    targets = mergeWatchlists(...explicitLists);
  } else {
    const { whales } = await fetchLeaderboardWhales(options.testnet, options.window, {
      minAccountValue: options.minAccountValue,
      sort: options.sort,
      limit: options.top,
    });
    targets = whales.map((w) => ({ address: w.address, label: w.displayName }));
  }

  const mids = await client.getAllMids();
  const perWalletRisks = await runWithConcurrency(targets, 5, async (target) => {
    try {
      const summary = await client.getPerpAccountSummary({ user: target.address });
      return extractPositionRisks(target.address, target.label, summary, mids);
    } catch {
      return [] as WhalePositionRisk[];
    }
  });

  const allPositions = perWalletRisks.flat();
  const ranked = rankLiquidationRisks(allPositions, {
    minNotional: options.minNotional,
    maxDistancePct: options.maxDistPct,
    limit: options.limit,
  });
  const totalAtRiskUsd = ranked.reduce((sum, pos) => sum + pos.notionalUsd, 0);
  const capturedAt = new Date().toISOString();

  const exporter = options.out
    ? new StructuredExporter(
        options.out,
        resolveExportFormat(options.out, options.format),
        LIQUIDATIONS_EXPORT_COLUMNS,
      )
    : undefined;

  if (exporter) {
    for (const pos of ranked) {
      exporter.append({
        capturedAt,
        network,
        ...pos,
      });
    }
  }

  if (options.json) {
    console.log(
      JSON.stringify(
        {
          capturedAt,
          network,
          walletsScanned: targets.length,
          positionsScanned: allPositions.length,
          maxDistancePct: options.maxDistPct,
          minNotionalUsd: options.minNotional,
          totalAtRiskUsd,
          positions: ranked,
        },
        null,
        2,
      ),
    );
    return;
  }

  console.log(
    'Hyperliquid whale liquidation radar (' +
      network +
      ', scanned ' +
      targets.length +
      ' wallets, ' +
      allPositions.length +
      ' open positions)',
  );
  console.log(
    'Filters: distance to liquidation <= ' +
      options.maxDistPct +
      '%  |  notional >= ' +
      formatCompactUsd(options.minNotional) +
      '  |  matched notional at risk: ' +
      formatCompactUsd(totalAtRiskUsd),
  );
  if (exporter) {
    console.log(
      'Exported ' + exporter.count + ' position snapshot(s) (' + exporter.format + ') -> ' + exporter.filePath,
    );
  }
  console.log('');

  if (ranked.length === 0) {
    console.log('No open whale positions matched those liquidation-distance filters.');
    return;
  }

  const columns: Column[] = [
    { header: 'Wallet' },
    { header: 'Coin' },
    { header: 'Side' },
    { header: 'Notional', align: 'right' },
    { header: 'Mark', align: 'right' },
    { header: 'Liq px', align: 'right' },
    { header: 'Dist to liq', align: 'right' },
    { header: 'uPnL', align: 'right' },
    { header: 'Lev', align: 'right' },
  ];

  const rows = ranked.map((pos) => [
    pos.label ? pos.label.slice(0, 14) + ' (' + shortAddress(pos.address) + ')' : shortAddress(pos.address),
    pos.coin,
    pos.side,
    formatCompactUsd(pos.notionalUsd),
    formatPrice(pos.markPx),
    formatPrice(pos.liquidationPx),
    formatPercent(pos.distanceToLiqPct),
    formatCompactUsd(pos.unrealisedPnl),
    pos.leverage + 'x',
  ]);

  console.log(renderTable(columns, rows));
}
