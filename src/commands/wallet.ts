import type { WalletOptions } from '../args.js';
import { createRestClient, networkLabel, normaliseAddress } from '../client.js';
import {
  formatCompactUsd,
  formatPercent,
  formatPrice,
  formatSize,
  formatTimeIso,
  formatUsd,
} from '../format.js';
import { buildWalletOverview } from '../positions.js';
import { renderTable, type Column } from '../table.js';

export async function runWallet(options: WalletOptions): Promise<void> {
  const address = normaliseAddress(options.address ?? process.env.HYPERLIQUID_WHALE_ADDRESS);
  const network = networkLabel(options.testnet);
  const client = createRestClient(options.testnet);

  const [summary, mids, openOrders, fills] = await Promise.all([
    client.getPerpAccountSummary({ user: address }),
    client.getAllMids(),
    client.getOpenOrders({ user: address }),
    client.getUserFills({ user: address }),
  ]);

  const overview = buildWalletOverview(address, summary, mids);
  const recentFills = fills.slice(0, options.fills);

  if (options.json) {
    console.log(
      JSON.stringify(
        {
          network,
          overview,
          openOrderCount: openOrders.length,
          openOrders: openOrders.slice(0, 25),
          recentFills,
        },
        null,
        2,
      ),
    );
    return;
  }

  console.log('Hyperliquid whale wallet (' + network + '): ' + address);
  console.log(
    'Equity: ' +
      formatUsd(overview.accountValue) +
      '  |  Notional: ' +
      formatCompactUsd(overview.totalNotionalUsd) +
      '  |  Margin ratio: ' +
      formatPercent(overview.marginRatioPct) +
      '  |  Withdrawable: ' +
      formatUsd(overview.withdrawable) +
      '  |  Open orders: ' +
      openOrders.length,
  );
  console.log('');

  if (overview.positions.length === 0) {
    console.log('No open perpetual positions.');
  } else {
    const posCols: Column[] = [
      { header: 'Coin' },
      { header: 'Side' },
      { header: 'Size', align: 'right' },
      { header: 'Notional', align: 'right' },
      { header: 'Entry', align: 'right' },
      { header: 'Mark', align: 'right' },
      { header: 'Liq px', align: 'right' },
      { header: 'Dist to liq', align: 'right' },
      { header: 'uPnL', align: 'right' },
      { header: 'Lev', align: 'right' },
    ];
    const posRows = overview.positions.map((pos) => [
      pos.coin,
      pos.side,
      formatSize(pos.size),
      formatCompactUsd(pos.notionalUsd),
      formatPrice(pos.entryPx),
      formatPrice(pos.markPx),
      formatPrice(pos.liquidationPx),
      formatPercent(pos.distanceToLiqPct),
      formatCompactUsd(pos.unrealisedPnl),
      pos.leverage + 'x ' + pos.leverageType,
    ]);
    console.log('Open positions (' + overview.positions.length + '):');
    console.log(renderTable(posCols, posRows));
  }

  console.log('');
  if (recentFills.length === 0) {
    console.log('No recent fills.');
  } else {
    const fillCols: Column[] = [
      { header: 'Time (UTC)' },
      { header: 'Coin' },
      { header: 'Direction' },
      { header: 'Size', align: 'right' },
      { header: 'Price', align: 'right' },
      { header: 'Notional', align: 'right' },
      { header: 'Closed PnL', align: 'right' },
    ];
    const fillRows = recentFills.map((fill) => {
      const px = Number(fill.px);
      const sz = Number(fill.sz);
      const notional = Number.isFinite(px) && Number.isFinite(sz) ? px * sz : 0;
      const closedPnl = Number(fill.closedPnl);
      return [
        formatTimeIso(fill.time),
        fill.coin,
        fill.dir,
        formatSize(Number.isFinite(sz) ? sz : 0),
        formatPrice(Number.isFinite(px) ? px : null),
        formatCompactUsd(notional),
        Number.isFinite(closedPnl) ? formatCompactUsd(closedPnl) : '-',
      ];
    });
    console.log('Recent fills (showing ' + recentFills.length + '):');
    console.log(renderTable(fillCols, fillRows));
  }
}
