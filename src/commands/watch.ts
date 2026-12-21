import type { WatchOptions } from '../args.js';
import { createWebsocketClient, networkLabel, parseAddressList } from '../client.js';
import { resolveExportFormat, StructuredExporter } from '../export.js';
import { formatCompactUsd, formatPrice, formatSize, formatTimeIso, formatUsd, shortAddress } from '../format.js';
import { fetchLeaderboardWhales } from '../leaderboard.js';
import { loadWatchlistFile, mergeWatchlists, type WatchlistEntry } from '../watchlist.js';
import { dispatchWebhook, shouldAlertForNotional, validateWebhookUrl } from '../webhook.js';

export const WATCH_EXPORT_COLUMNS = [
  'network',
  'type',
  'isSnapshot',
  'wallet',
  'label',
  'time',
  'isoTime',
  'coin',
  'dir',
  'side',
  'px',
  'sz',
  'notionalUsd',
  'closedPnl',
  'hash',
] as const;

export async function runWatch(options: WatchOptions): Promise<void> {
  const network = networkLabel(options.testnet);
  const webhookUrl = options.webhook ?? process.env.WHALE_WEBHOOK_URL?.trim();
  const validatedWebhook = webhookUrl ? validateWebhookUrl(webhookUrl) : undefined;
  const webhookEnabled = Boolean(validatedWebhook) || options.webhookDryRun;
  const isWebhookLive = Boolean(validatedWebhook) && options.live && !options.webhookDryRun;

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

  let watchlist: WatchlistEntry[];
  if (explicitLists.length > 0) {
    watchlist = mergeWatchlists(...explicitLists);
  } else if (options.top !== undefined) {
    const { whales } = await fetchLeaderboardWhales(options.testnet, 'day', {
      minAccountValue: 100_000,
      sort: 'volume',
      limit: options.top,
    });
    watchlist = whales.map((w) => ({ address: w.address, label: w.displayName }));
  } else if (process.env.HYPERLIQUID_WHALE_ADDRESS?.trim()) {
    watchlist = parseAddressList(process.env.HYPERLIQUID_WHALE_ADDRESS).map((address) => ({
      address,
      label: null,
    }));
  } else {
    throw new Error(
      'Pass --wallets 0x..., --wallets-file <path>, --address 0x..., or --top <n> to watch whale fills.',
    );
  }

  if (watchlist.length === 0) {
    throw new Error('No whale addresses resolved for watch.');
  }

  const labelByAddress = new Map<string, string | null>(
    watchlist.map((entry) => [entry.address, entry.label]),
  );
  const addresses = watchlist.map((entry) => entry.address);

  const exporter = options.out
    ? new StructuredExporter(
        options.out,
        resolveExportFormat(options.out, options.format),
        WATCH_EXPORT_COLUMNS,
      )
    : undefined;

  const ws = createWebsocketClient(options.testnet);

  if (!options.json) {
    console.log(
      'Watching ' +
        addresses.length +
        ' Hyperliquid ' +
        network +
        ' whale wallet' +
        (addresses.length === 1 ? '' : 's') +
        ' on userFills (min ' +
        formatUsd(options.minUsd, 0) +
        (options.durationSec ? ', ' + options.durationSec + 's window' : ', Ctrl+C to stop') +
        ')',
    );
    if (webhookEnabled) {
      console.log(
        'Webhook alerts: ' +
          (isWebhookLive
            ? 'LIVE POST enabled -> ' + validatedWebhook
            : 'DRY-RUN' +
              (validatedWebhook ? ' -> ' + validatedWebhook : ' (printing JSON payloads)')),
      );
    }
    if (exporter) {
      console.log('Exporting fills (' + exporter.format + ') -> ' + exporter.filePath);
    }
    console.log('');
  }

  let fillCount = 0;

  ws.on('message', (event) => {
    if (event.channel !== 'userFills') {
      return;
    }
    if (event.data.isSnapshot && !options.includeSnapshot) {
      return;
    }
    const wallet = event.data.user.toLowerCase();
    const label = labelByAddress.get(wallet) ?? null;
    for (const fill of event.data.fills) {
      const px = Number(fill.px);
      const sz = Number(fill.sz);
      const notionalUsd = Number.isFinite(px) && Number.isFinite(sz) ? px * sz : 0;
      if (!shouldAlertForNotional(notionalUsd, options.minUsd)) {
        continue;
      }
      fillCount += 1;
      const closedPnl = Number(fill.closedPnl);
      const record = {
        network,
        type: 'whale_fill',
        isSnapshot: Boolean(event.data.isSnapshot),
        wallet,
        label,
        time: fill.time,
        isoTime: formatTimeIso(fill.time),
        coin: fill.coin,
        dir: fill.dir,
        side: fill.side === 'B' ? 'BUY' : 'SELL',
        px,
        sz,
        notionalUsd,
        closedPnl: Number.isFinite(closedPnl) ? closedPnl : 0,
        hash: fill.hash,
      };
      const walletTag = label ? label + ' (' + shortAddress(wallet) + ')' : shortAddress(wallet);
      const summary =
        record.isoTime +
        '  ' +
        walletTag +
        '  ' +
        record.coin.padEnd(6) +
        '  ' +
        record.dir.padEnd(12) +
        '  ' +
        formatCompactUsd(notionalUsd).padStart(9) +
        '  (' +
        formatSize(sz) +
        ' @ ' +
        formatPrice(px) +
        ')' +
        (record.closedPnl !== 0 ? '  closedPnL ' + formatCompactUsd(record.closedPnl) : '') +
        (record.isSnapshot ? '  [snapshot]' : '');

      if (options.json) {
        console.log(JSON.stringify(record));
      } else {
        console.log(summary);
      }

      if (exporter) {
        exporter.append(record);
      }

      if (webhookEnabled && !record.isSnapshot) {
        void dispatchWebhook(
          validatedWebhook,
          {
            source: 'hyperliquid-whale-tracker',
            network,
            kind: 'whale_fill',
            timestamp: record.isoTime,
            summary,
            data: record,
          },
          {
            live: isWebhookLive,
            dryRun: options.webhookDryRun,
            onDryRun: options.webhookDryRun
              ? (body) => {
                  const line = '[webhook dry-run] ' + body;
                  if (options.json) {
                    console.error(line);
                  } else {
                    console.log(line);
                  }
                }
              : undefined,
          },
        ).catch((err: unknown) => {
          const message = err instanceof Error ? err.message : String(err);
          console.error('Webhook delivery error: ' + message);
        });
      }
    }
  });

  await ws.subscribe(
    addresses.map((user) => ({ type: 'userFills' as const, user, aggregateByTime: true })),
  );

  await new Promise<void>((resolve) => {
    let finished = false;
    const finish = () => {
      if (finished) {
        return;
      }
      finished = true;
      ws.close();
      if (!options.json) {
        console.log('');
        console.log(
          'Received ' +
            fillCount +
            ' matching whale fill' +
            (fillCount === 1 ? '' : 's') +
            (exporter ? ' (exported ' + exporter.count + ' to ' + exporter.filePath + ')' : '') +
            '.',
        );
      }
      resolve();
    };
    process.once('SIGINT', finish);
    if (options.durationSec !== undefined) {
      setTimeout(finish, options.durationSec * 1000);
    }
  });
}
