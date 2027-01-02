import { existsSync } from 'node:fs';
import { createRestClient, networkLabel, normaliseAddress } from '../client.js';
import { resolveExportFormat, StructuredExporter } from '../export.js';
import { formatSize, formatTimeIso, formatUsd, shortAddress } from '../format.js';
import { downloadLedger, summariseCounterparties, summariseLedger, type LedgerEntry } from '../ledger.js';
import type { LedgerOptions } from '../ledger-options.js';
import { renderTable } from '../table.js';
import { loadWatchlistFile, mergeWatchlists, type WatchlistEntry } from '../watchlist.js';

export function filterLedger(entries: LedgerEntry[], options: LedgerOptions): LedgerEntry[] {
  return entries.filter((e) =>
    (options.types.length === 0 || options.types.includes(e.type)) &&
    (options.tokens.length === 0 || (e.token !== null && options.tokens.includes(e.token.toUpperCase()))) &&
    (options.direction === undefined || e.direction === options.direction) &&
    (options.counterparty === undefined || e.counterparty === options.counterparty) &&
    (options.minUsd === 0 || (e.usd !== null && e.usd >= options.minUsd))
  );
}

export async function runLedger(options: LedgerOptions): Promise<void> {
  const selected: WatchlistEntry[] = options.addresses.map((address) => ({ address, label: null }));
  if (options.walletsFile) selected.push(...loadWatchlistFile(options.walletsFile));
  if (selected.length === 0) {
    selected.push({ address: normaliseAddress(process.env.HYPERLIQUID_WHALE_ADDRESS), label: null });
  }
  const wallets = mergeWatchlists(selected);
  if (wallets.length > 50) throw new Error('The ledger command supports up to 50 wallets');
  if (options.out && existsSync(options.out)) throw new Error('Export file already exists: ' + options.out);

  const client = createRestClient(options.testnet);
  const endTime = Date.now();
  const startTime = endTime - options.days * 86_400_000;
  const entries: LedgerEntry[] = [];
  const errors: { wallet: string; error: string }[] = [];
  for (const wallet of wallets) {
    try {
      entries.push(...filterLedger(await downloadLedger(client, wallet.address, startTime, endTime), options));
    } catch (error) {
      errors.push({
        wallet: wallet.address,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
  entries.sort((a, b) => b.time - a.time);
  const summary = summariseLedger(entries);
  const counterparties = summariseCounterparties(entries);
  const network = networkLabel(options.testnet);

  if (options.out) {
    const columns = options.exportData === 'summary'
      ? ['wallet', 'token', 'entries', 'received', 'sent', 'net', 'internal', 'other']
      : options.exportData === 'counterparties'
        ? ['wallet', 'counterparty', 'token', 'entries', 'received', 'sent', 'net']
        : ['wallet', 'time', 'type', 'direction', 'token', 'amount', 'usd', 'counterparty', 'hash', 'delta'];
    const exporter = new StructuredExporter(options.out, resolveExportFormat(options.out, options.format), columns);
    const rows = options.exportData === 'summary' ? summary
      : options.exportData === 'counterparties' ? counterparties
        : entries.map((e) => ({ ...e, time: new Date(e.time).toISOString() }));
    for (const row of rows) exporter.append({ ...row });
    console.error('Exported ' + exporter.count + ' rows to ' + options.out);
  }

  if (options.json) {
    console.log(JSON.stringify({
      network,
      from: new Date(startTime).toISOString(),
      to: new Date(endTime).toISOString(),
      wallets,
      totalEntries: entries.length,
      summary,
      counterparties: counterparties.slice(0, options.limit),
      entries: entries.slice(0, options.limit),
      errors,
    }, null, 2));
  } else {
    const labels = new Map(wallets.map((w) => [w.address, w.label ?? shortAddress(w.address)]));
    const label = (address: string): string => labels.get(address) ?? shortAddress(address);
    const amount = (n: number): string => n.toLocaleString('en-GB', { maximumFractionDigits: 6 });
    console.log('Hyperliquid ledger (' + network + '), last ' + options.days + ' days');
    if (entries.length === 0) {
      console.log('No ledger entries found.');
    } else {
      console.log(renderTable(
        [
          { header: 'Time' }, { header: 'Wallet' }, { header: 'Type' }, { header: 'Direction' },
          { header: 'Amount', align: 'right' }, { header: 'USD', align: 'right' }, { header: 'Counterparty' },
        ],
        entries.slice(0, options.limit).map((e) => [
          formatTimeIso(e.time), label(e.wallet), e.type, e.direction,
          e.amount === null ? '-' : amount(e.amount) + ' ' + (e.token ?? ''),
          e.usd === null ? '-' : formatUsd(e.usd),
          e.counterparty ? label(e.counterparty) : '-',
        ]),
      ));
      console.log('');
      console.log('Showing ' + Math.min(options.limit, entries.length) + ' of ' + entries.length + ' matching entries.');
      console.log('');
      console.log('Totals by wallet and token');
      console.log(renderTable(
        [
          { header: 'Wallet' }, { header: 'Token' }, { header: 'Received', align: 'right' },
          { header: 'Sent', align: 'right' }, { header: 'Net', align: 'right' },
          { header: 'Internal', align: 'right' },
        ],
        summary.map((s) => [
          label(s.wallet), s.token, formatSize(s.received), formatSize(s.sent), formatSize(s.net), formatSize(s.internal),
        ]),
      ));
      if (counterparties.length) {
        console.log('');
        console.log('Counterparties by number of entries');
        console.log(renderTable(
          [
            { header: 'Wallet' }, { header: 'Counterparty' }, { header: 'Token' },
            { header: 'Entries', align: 'right' }, { header: 'Received', align: 'right' },
            { header: 'Sent', align: 'right' }, { header: 'Net', align: 'right' },
          ],
          counterparties.slice(0, options.limit).map((s) => [
            label(s.wallet), label(s.counterparty), s.token, String(s.entries),
            formatSize(s.received), formatSize(s.sent), formatSize(s.net),
          ]),
        ));
      }
    }
    for (const e of errors) console.error('Error reading ' + e.wallet + ': ' + e.error);
  }
  if (errors.length) process.exitCode = 1;
}
