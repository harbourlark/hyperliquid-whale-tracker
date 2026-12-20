import type { LeaderboardOptions } from '../args.js';
import { networkLabel } from '../client.js';
import { formatCompactUsd, formatPercent, formatUsd } from '../format.js';
import { fetchLeaderboardWhales, type WhaleLeaderboardEntry } from '../leaderboard.js';
import { renderTable, type Column } from '../table.js';

function truncateName(name: string | null, max = 24): string {
  if (!name) {
    return '-';
  }
  return name.length > max ? name.slice(0, max - 1) + '...' : name;
}

export async function runLeaderboard(options: LeaderboardOptions): Promise<void> {
  const network = networkLabel(options.testnet);
  const { totalMatched, whales } = await fetchLeaderboardWhales(options.testnet, options.window, {
    minAccountValue: options.minAccountValue,
    sort: options.sort,
    limit: options.limit,
  });

  if (options.json) {
    console.log(
      JSON.stringify(
        {
          network,
          window: options.window,
          sort: options.sort,
          minAccountValue: options.minAccountValue,
          totalRowsParsed: totalMatched,
          whales,
        },
        null,
        2,
      ),
    );
    return;
  }

  console.log(
    'Hyperliquid leaderboard whales (' +
      network +
      ', window: ' +
      options.window +
      ', sorted by: ' +
      options.sort +
      ', min equity: ' +
      formatUsd(options.minAccountValue, 0) +
      ')',
  );
  console.log('');

  if (whales.length === 0) {
    console.log('No leaderboard wallets matched those filters.');
    return;
  }

  const columns: Column[] = [
    { header: '#', align: 'right' },
    { header: 'Name' },
    { header: 'Public address' },
    { header: 'Account value', align: 'right' },
    { header: 'PnL', align: 'right' },
    { header: 'ROI', align: 'right' },
    { header: 'Volume', align: 'right' },
  ];

  const rows = whales.map((entry: WhaleLeaderboardEntry, idx: number) => [
    String(idx + 1),
    truncateName(entry.displayName),
    entry.address,
    formatCompactUsd(entry.accountValue),
    formatCompactUsd(entry.pnl),
    entry.roi !== null ? formatPercent(entry.roi * 100) : '-',
    entry.volume !== null ? formatCompactUsd(entry.volume) : '-',
  ]);

  console.log(renderTable(columns, rows));
}
