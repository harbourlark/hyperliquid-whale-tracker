import { existsSync } from 'node:fs';
import type { FundingOptions } from '../args.js';
import { createRestClient, networkLabel, normaliseAddress, parseAddressList } from '../client.js';
import { resolveExportFormat, StructuredExporter } from '../export.js';
import { formatUsd, shortAddress } from '../format.js';
import { downloadFunding, summariseFunding, type FundingPayment } from '../funding.js';
import { renderTable } from '../table.js';
import { loadWatchlistFile, mergeWatchlists, type WatchlistEntry } from '../watchlist.js';

export async function runFunding(options: FundingOptions): Promise<void> {
  const entries: WatchlistEntry[] = options.wallets
    ? parseAddressList(options.wallets).map((address) => ({ address, label: null }))
    : [];
  if (options.walletsFile) entries.push(...loadWatchlistFile(options.walletsFile));
  if (entries.length === 0) {
    entries.push({
      address: normaliseAddress(process.env.HYPERLIQUID_WHALE_ADDRESS),
      label: null,
    });
  }
  const wallets = mergeWatchlists(entries);
  if (wallets.length > 50) throw new Error('The funding command supports up to 50 wallets');
  if (options.out && existsSync(options.out)) {
    throw new Error('Export file already exists: ' + options.out);
  }

  const client = createRestClient(options.testnet);
  const endTime = Date.now();
  const startTime = endTime - options.days * 86_400_000;
  const payments: FundingPayment[] = [];
  const errors: { wallet: string; error: string }[] = [];
  for (const wallet of wallets) {
    try {
      const rows = await downloadFunding(client, wallet.address, startTime, endTime);
      payments.push(...rows.filter((p) => options.coins.length === 0 || options.coins.includes(p.coin)));
    } catch (error) {
      errors.push({
        wallet: wallet.address,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
  const summary = summariseFunding(payments);
  const received = payments.reduce((sum, p) => sum + Math.max(0, p.amount), 0);
  const paid = payments.reduce((sum, p) => sum + Math.max(0, -p.amount), 0);
  const network = networkLabel(options.testnet);
  const totals = { received, paid, net: received - paid };

  if (options.out) {
    const details = options.details;
    const exporter = new StructuredExporter(
      options.out,
      resolveExportFormat(options.out, options.format),
      details
        ? ['wallet', 'time', 'coin', 'amount', 'positionSize', 'fundingRate']
        : ['wallet', 'coin', 'payments', 'received', 'paid', 'net'],
    );
    if (details) {
      for (const p of payments) exporter.append({ ...p, time: new Date(p.time).toISOString() });
    } else {
      for (const row of summary) exporter.append({ ...row });
    }
    console.error('Exported ' + exporter.count + ' rows to ' + options.out);
  }

  if (options.json) {
    console.log(JSON.stringify({
      network,
      from: new Date(startTime).toISOString(),
      to: new Date(endTime).toISOString(),
      wallets,
      totals,
      summary,
      ...(options.details ? { payments } : {}),
      errors,
    }, null, 2));
  } else {
    console.log('Hyperliquid funding payments (' + network + '), last ' + options.days + ' days');
    const labels = new Map(wallets.map((w) => [w.address, w.label ?? shortAddress(w.address)]));
    if (summary.length === 0) {
      console.log('No funding payments found.');
    } else {
      console.log(renderTable(
        [
          { header: 'Wallet' },
          { header: 'Coin' },
          { header: 'Payments', align: 'right' },
          { header: 'Received', align: 'right' },
          { header: 'Paid', align: 'right' },
          { header: 'Net', align: 'right' },
        ],
        summary.map((s) => [
          labels.get(s.wallet) ?? s.wallet,
          s.coin,
          String(s.payments),
          formatUsd(s.received),
          formatUsd(s.paid),
          formatUsd(s.net),
        ]),
      ));
      console.log('Total received: ' + formatUsd(received) + '  |  Total paid: ' + formatUsd(paid) +
        '  |  Net: ' + formatUsd(totals.net));
    }
    for (const e of errors) console.error('Error reading ' + e.wallet + ': ' + e.error);
  }
  if (errors.length) process.exitCode = 1;
}
