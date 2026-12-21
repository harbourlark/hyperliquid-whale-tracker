import type { TradesOptions } from '../args.js';
import { createWebsocketClient, networkLabel } from '../client.js';
import { resolveExportFormat, StructuredExporter } from '../export.js';
import { formatCompactUsd, formatPrice, formatSize, formatTimeIso, formatUsd, shortAddress } from '../format.js';
import { dispatchWebhook, shouldAlertForNotional, validateWebhookUrl } from '../webhook.js';

export const TRADES_EXPORT_COLUMNS = [
  'network',
  'type',
  'time',
  'isoTime',
  'coin',
  'side',
  'px',
  'sz',
  'notionalUsd',
  'buyer',
  'seller',
  'hash',
  'tid',
] as const;

export interface WhaleTradeRecord {
  network: 'mainnet' | 'testnet';
  type: 'whale_trade';
  time: number;
  isoTime: string;
  coin: string;
  side: 'BUY' | 'SELL';
  px: number;
  sz: number;
  notionalUsd: number;
  buyer: string | null;
  seller: string | null;
  hash: string;
  tid: number;
}

export function evaluateWhaleTrade(
  trade: {
    coin: string;
    side: 'A' | 'B';
    px: string;
    sz: string;
    time: number;
    hash: string;
    tid: number;
    users?: [string, string];
  },
  minUsd: number,
  network: 'mainnet' | 'testnet',
): WhaleTradeRecord | null {
  const px = Number(trade.px);
  const sz = Number(trade.sz);
  if (!Number.isFinite(px) || !Number.isFinite(sz)) {
    return null;
  }
  const notionalUsd = px * sz;
  if (!shouldAlertForNotional(notionalUsd, minUsd)) {
    return null;
  }
  const buyer = trade.users?.[0] ? trade.users[0].toLowerCase() : null;
  const seller = trade.users?.[1] ? trade.users[1].toLowerCase() : null;
  return {
    network,
    type: 'whale_trade',
    time: trade.time,
    isoTime: formatTimeIso(trade.time),
    coin: trade.coin,
    side: trade.side === 'B' ? 'BUY' : 'SELL',
    px,
    sz,
    notionalUsd,
    buyer,
    seller,
    hash: trade.hash,
    tid: trade.tid,
  };
}

export async function runTrades(options: TradesOptions): Promise<void> {
  const network = networkLabel(options.testnet);
  const webhookUrl = options.webhook ?? process.env.WHALE_WEBHOOK_URL?.trim();
  const validatedWebhook = webhookUrl ? validateWebhookUrl(webhookUrl) : undefined;
  const webhookEnabled = Boolean(validatedWebhook) || options.webhookDryRun;
  const isWebhookLive = Boolean(validatedWebhook) && options.live && !options.webhookDryRun;

  const exporter = options.out
    ? new StructuredExporter(
        options.out,
        resolveExportFormat(options.out, options.format),
        TRADES_EXPORT_COLUMNS,
      )
    : undefined;

  const ws = createWebsocketClient(options.testnet);

  if (!options.json) {
    console.log(
      'Streaming Hyperliquid ' +
        network +
        ' whale trades for ' +
        options.coins.join(', ') +
        ' (min ' +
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
      console.log('Exporting trades (' + exporter.format + ') -> ' + exporter.filePath);
    }
    console.log('');
  }

  let matchedCount = 0;
  let totalNotional = 0;

  ws.on('message', (event) => {
    if (event.channel !== 'trades') {
      return;
    }
    for (const trade of event.data) {
      const record = evaluateWhaleTrade(trade, options.minUsd, network);
      if (!record) {
        continue;
      }
      matchedCount += 1;
      totalNotional += record.notionalUsd;

      const summary =
        record.isoTime +
        '  ' +
        record.coin.padEnd(6) +
        '  ' +
        record.side.padEnd(4) +
        '  ' +
        formatCompactUsd(record.notionalUsd).padStart(9) +
        '  (' +
        formatSize(record.sz) +
        ' @ ' +
        formatPrice(record.px) +
        ')' +
        (record.buyer && record.seller
          ? '  buyer ' + shortAddress(record.buyer) + '  seller ' + shortAddress(record.seller)
          : '');

      if (options.json) {
        console.log(JSON.stringify(record));
      } else {
        console.log(summary);
      }

      if (exporter) {
        exporter.append(record as unknown as Record<string, unknown>);
      }

      if (webhookEnabled) {
        void dispatchWebhook(
          validatedWebhook,
          {
            source: 'hyperliquid-whale-tracker',
            network,
            kind: 'whale_trade',
            timestamp: record.isoTime,
            summary,
            data: record as unknown as Record<string, unknown>,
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

  await ws.subscribe(options.coins.map((coin) => ({ type: 'trades' as const, coin })));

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
          'Captured ' +
            matchedCount +
            ' whale trade' +
            (matchedCount === 1 ? '' : 's') +
            ' totalling ' +
            formatCompactUsd(totalNotional) +
            ' USD' +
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
