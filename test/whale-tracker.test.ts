import assert from 'node:assert/strict';
import test from 'node:test';
import type { PerpAccountSummaryResponse } from '@siebly/hyperliquid-api';
import { parseArgs } from '../src/args.js';
import { normaliseAddress, parseAddressList } from '../src/client.js';
import { evaluateWhaleTrade } from '../src/commands/trades.js';
import {
  filterAndSortLeaderboard,
  leaderboardStatsUrl,
  parseLeaderboardPayload,
} from '../src/leaderboard.js';
import {
  buildWalletOverview,
  computeLiquidationDistancePct,
  extractPositionRisks,
  rankLiquidationRisks,
} from '../src/positions.js';
import { dispatchWebhook, validateWebhookUrl } from '../src/webhook.js';

test('parseArgs parses trades defaults and flags', () => {
  const defaults = parseArgs(['trades']);
  assert.equal(defaults.command, 'trades');
  assert.deepEqual(defaults.coins, ['BTC', 'ETH', 'SOL', 'HYPE']);
  assert.equal(defaults.minUsd, 50_000);
  assert.equal(defaults.live, false);

  const custom = parseArgs([
    'trades',
    '--coins',
    'btc,hype',
    '--min-usd',
    '25000',
    '--duration',
    '10',
    '--testnet',
    '--json',
    '--live',
  ]);
  assert.equal(custom.command, 'trades');
  assert.deepEqual(custom.coins, ['BTC', 'HYPE']);
  assert.equal(custom.minUsd, 25_000);
  assert.equal(custom.durationSec, 10);
  assert.equal(custom.testnet, true);
  assert.equal(custom.json, true);
  assert.equal(custom.live, true);
});

test('parseArgs rejects invalid window, sort, and unknown commands', () => {
  assert.throws(() => parseArgs(['leaderboard', '--window', 'year']), /--window/);
  assert.throws(() => parseArgs(['leaderboard', '--sort', 'sharpe']), /--sort/);
  assert.throws(() => parseArgs(['unknown']), /Unknown command/);
  assert.throws(() => parseArgs(['liquidations', '--max-dist-pct', '0']), /positive number/);
});

test('address validation normalises and deduplicates 0x addresses', () => {
  const upper = '0xABCDEF1234567890ABCDEF1234567890ABCDEF12';
  assert.equal(normaliseAddress(upper), upper.toLowerCase());
  assert.deepEqual(parseAddressList(upper + ', ' + upper.toLowerCase()), [upper.toLowerCase()]);
  assert.throws(() => normaliseAddress('0x1234'), /42 character hex address/);
  assert.throws(() => normaliseAddress(''), /is required/);
});

test('leaderboard parser and filter sort correctly', () => {
  assert.equal(leaderboardStatsUrl(false), 'https://stats-data.hyperliquid.xyz/Mainnet/leaderboard');
  assert.equal(leaderboardStatsUrl(true), 'https://stats-data.hyperliquid.xyz/Testnet/leaderboard');

  const raw = {
    leaderboardRows: [
      {
        ethAddress: '0x1111111111111111111111111111111111111111',
        accountValue: '2500000',
        displayName: 'AlphaWhale',
        windowPerformances: [['month', { pnl: '320000', roi: '0.15', vlm: '12000000' }]],
      },
      {
        ethAddress: '0x2222222222222222222222222222222222222222',
        accountValue: '50000',
        displayName: 'SmallAccount',
        windowPerformances: [['month', { pnl: '900000', roi: '0.90', vlm: '500000' }]],
      },
      {
        ethAddress: '0x3333333333333333333333333333333333333333',
        accountValue: '1200000',
        displayName: null,
        windowPerformances: [['month', { pnl: '540000', roi: '0.45', vlm: '9500000' }]],
      },
    ],
  };

  const parsed = parseLeaderboardPayload(raw, 'month');
  assert.equal(parsed.length, 3);

  const byPnl = filterAndSortLeaderboard(parsed, {
    minAccountValue: 100_000,
    sort: 'pnl',
    limit: 5,
  });
  assert.equal(byPnl.length, 2);
  assert.equal(byPnl[0]?.address, '0x3333333333333333333333333333333333333333');
  assert.equal(byPnl[1]?.address, '0x1111111111111111111111111111111111111111');
});

test('computeLiquidationDistancePct handles long, short, and null prices', () => {
  assert.equal(computeLiquidationDistancePct('LONG', 100_000, 90_000), 10);
  assert.equal(computeLiquidationDistancePct('SHORT', 100_000, 108_000), 8);
  assert.equal(computeLiquidationDistancePct('LONG', 100_000, null), null);
  assert.equal(computeLiquidationDistancePct('SHORT', 0, 108_000), null);
});

test('extractPositionRisks and rankLiquidationRisks order closest positions first', () => {
  const summary: PerpAccountSummaryResponse = {
    assetPositions: [
      {
        type: 'oneWay',
        position: {
          coin: 'BTC',
          szi: '2.5',
          entryPx: '95000',
          positionValue: '250000',
          unrealizedPnl: '12500',
          returnOnEquity: '0.25',
          liquidationPx: '96000',
          marginUsed: '25000',
          maxLeverage: 50,
          leverage: { type: 'cross', value: 10 },
          cumFunding: { allTime: '0', sinceOpen: '0', sinceChange: '0' },
        },
      },
      {
        type: 'oneWay',
        position: {
          coin: 'ETH',
          szi: '-100',
          entryPx: '3200',
          positionValue: '300000',
          unrealizedPnl: '20000',
          returnOnEquity: '0.30',
          liquidationPx: '3300',
          marginUsed: '30000',
          maxLeverage: 50,
          leverage: { type: 'cross', value: 10 },
          cumFunding: { allTime: '0', sinceOpen: '0', sinceChange: '0' },
        },
      },
    ],
    crossMaintenanceMarginUsed: '10000',
    crossMarginSummary: {
      accountValue: '200000',
      totalMarginUsed: '55000',
      totalNtlPos: '550000',
      totalRawUsd: '200000',
    },
    marginSummary: {
      accountValue: '200000',
      totalMarginUsed: '55000',
      totalNtlPos: '550000',
      totalRawUsd: '200000',
    },
    time: 1700000000000,
    withdrawable: '145000',
  };

  const mids = { BTC: '100000', ETH: '3000' };
  const addr = '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
  const overview = buildWalletOverview(addr, summary, mids);
  assert.ok(Math.abs(overview.marginRatioPct - 27.5) < 1e-9);
  assert.equal(overview.positions.length, 2);

  const risks = extractPositionRisks(addr, 'WhaleA', summary, mids);
  const ranked = rankLiquidationRisks(risks, {
    minNotional: 100_000,
    maxDistancePct: 15,
    limit: 10,
  });
  assert.equal(ranked.length, 2);
  assert.equal(ranked[0]?.coin, 'BTC');
  assert.equal(ranked[0]?.distanceToLiqPct, 4);
  assert.equal(ranked[1]?.coin, 'ETH');
  assert.equal(ranked[1]?.distanceToLiqPct, 10);
});

test('evaluateWhaleTrade filters by USD notional threshold', () => {
  const small = evaluateWhaleTrade(
    {
      coin: 'SOL',
      side: 'B',
      px: '150',
      sz: '10',
      time: 1700000000000,
      hash: '0x1',
      tid: 1,
    },
    50_000,
    'mainnet',
  );
  assert.equal(small, null);

  const big = evaluateWhaleTrade(
    {
      coin: 'BTC',
      side: 'A',
      px: '100000',
      sz: '1.25',
      time: 1700000000000,
      hash: '0x2',
      tid: 2,
      users: ['0x1111111111111111111111111111111111111111', '0x2222222222222222222222222222222222222222'],
    },
    50_000,
    'mainnet',
  );
  assert.ok(big);
  assert.equal(big.side, 'SELL');
  assert.equal(big.notionalUsd, 125_000);
});

test('webhook URL validation and dry-run guard work as expected', async () => {
  assert.equal(validateWebhookUrl('https://hooks.example.com/whale'), 'https://hooks.example.com/whale');
  assert.equal(validateWebhookUrl('http://localhost:8787/hook'), 'http://localhost:8787/hook');
  assert.throws(() => validateWebhookUrl('http://example.com/insecure'), /https/);
  assert.throws(() => validateWebhookUrl('not-a-url'), /Invalid --webhook URL/);

  const dryRun = await dispatchWebhook(
    'https://hooks.example.com/whale',
    {
      source: 'hyperliquid-whale-tracker',
      network: 'mainnet',
      kind: 'whale_trade',
      timestamp: '2026-12-20 10:00:00Z',
      summary: 'BTC BUY $100K',
      data: {},
    },
    false,
  );
  assert.deepEqual(dryRun, { sent: false });
});

test('parseArgs parses liquidations and watch options', () => {
  const liq = parseArgs(['liquidations', '--top', '20', '--max-dist-pct', '12.5', '--min-notional', '100000', '--json']);
  assert.equal(liq.command, 'liquidations');
  assert.equal(liq.top, 20);
  assert.equal(liq.maxDistPct, 12.5);
  assert.equal(liq.minNotional, 100_000);
  assert.equal(liq.json, true);

  const watch = parseArgs(['watch', '--top', '5', '--min-usd', '5000', '--include-snapshot', '--duration', '15']);
  assert.equal(watch.command, 'watch');
  assert.equal(watch.top, 5);
  assert.equal(watch.minUsd, 5_000);
  assert.equal(watch.includeSnapshot, true);
  assert.equal(watch.durationSec, 15);
  assert.equal(watch.live, false);
});
