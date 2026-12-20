import type { WatchOptions } from '../args.js';
import { createWebsocketClient, networkLabel, parseAddressList } from '../client.js';
import { formatCompactUsd, formatPrice, formatSize, formatTimeIso, formatUsd, shortAddress } from '../format.js';
import { fetchLeaderboardWhales } from '../leaderboard.js';
import { dispatchWebhook, validateWebhookUrl } from '../webhook.js';

export async function runWatch(options: WatchOptions): Promise<void> {
  const network = networkLabel(options.testnet);
  const webhookUrl = options.webhook ?? process.env.WHALE_WEBHOOK_URL?.trim();
  const validatedWebhook = webhookUrl ? validateWebhookUrl(webhookUrl) : undefined;

  let addresses: string[];
  if (options.addresses && options.addresses.length > 0) {
    addresses = parseAddressList(options.addresses.join(','));
  } else if (options.top !== undefined) {
    const { whales } = await fetchLeaderboardWhales(options.testnet, 'day', {
      minAccountValue: 100_000,
      sort: 'volume',
      limit: options.top,
    });
    addresses = whales.map((w) => w.address);
  } else if (process.env.HYPERLIQUID_WHALE_ADDRESS?.trim()) {
    addresses = parseAddressList(process.env.HYPERLIQUID_WHALE_ADDRESS);
  } else {
    throw new Error('Pass --address 0x..., --addresses 0x...,0x..., or --top <n> to watch whale fills.');
  }

  if (addresses.length === 0) {
    throw new Error('No whale addresses resolved for watch.');
  }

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
    if (validatedWebhook) {
      console.log(
        'Webhook alerts: ' +
          (options.live ? 'LIVE POST enabled' : 'DRY-RUN (pass --live to POST)') +
          ' -> ' +
          validatedWebhook,
      );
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
    for (const fill of event.data.fills) {
      const px = Number(fill.px);
      const sz = Number(fill.sz);
      const notionalUsd = Number.isFinite(px) && Number.isFinite(sz) ? px * sz : 0;
      if (notionalUsd < options.minUsd) {
        continue;
      }
      fillCount += 1;
      const closedPnl = Number(fill.closedPnl);
      const record = {
        network,
        type: 'whale_fill',
        isSnapshot: Boolean(event.data.isSnapshot),
        wallet,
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
      const summary =
        record.isoTime +
        '  ' +
        shortAddress(wallet) +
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

      if (validatedWebhook && !record.isSnapshot) {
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
          options.live,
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
          'Received ' + fillCount + ' matching whale fill' + (fillCount === 1 ? '' : 's') + '.',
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
