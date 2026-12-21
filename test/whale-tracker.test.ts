import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  escapeCsvField,
  formatCsvRow,
  formatJsonlLine,
  resolveExportFormat,
  StructuredExporter,
} from '../src/export.js';
import { loadWatchlistFile, mergeWatchlists, parseWatchlistContent } from '../src/watchlist.js';
import {
  formatWebhookBody,
  shouldAlertForNotional,
} from '../src/webhook.js';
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
  assert.equal(dryRun.sent, false);
  assert.equal(dryRun.dryRun, true);
  assert.equal(dryRun.attempts, 0);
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


test('parseArgs parses v1.1.0 watchlist, webhook dry-run, and export flags', () => {
  const watch = parseArgs([
    'watch',
    '--wallets',
    '0x1111111111111111111111111111111111111111',
    '--wallets-file',
    './whales.txt',
    '--min-usd',
    '25000',
    '--webhook',
    'https://hooks.example.com/whale',
    '--webhook-dry-run',
    '--out',
    '/tmp/fills.jsonl',
    '--format',
    'jsonl',
  ]);
  assert.equal(watch.command, 'watch');
  assert.deepEqual(watch.addresses, ['0x1111111111111111111111111111111111111111']);
  assert.equal(watch.walletsFile, './whales.txt');
  assert.equal(watch.minUsd, 25_000);
  assert.equal(watch.webhookDryRun, true);
  assert.equal(watch.out, '/tmp/fills.jsonl');
  assert.equal(watch.format, 'jsonl');

  const liq = parseArgs([
    'liquidations',
    '--wallets-file',
    './whales.json',
    '--out',
    '/tmp/risks.csv',
    '--format',
    'csv',
  ]);
  assert.equal(liq.command, 'liquidations');
  assert.equal(liq.walletsFile, './whales.json');
  assert.equal(liq.out, '/tmp/risks.csv');
  assert.equal(liq.format, 'csv');

  const trades = parseArgs([
    'trades',
    '--webhook-dry-run',
    '--out',
    '/tmp/trades.csv',
  ]);
  assert.equal(trades.command, 'trades');
  assert.equal(trades.webhookDryRun, true);
  assert.equal(trades.out, '/tmp/trades.csv');
  assert.equal(trades.format, undefined);

  assert.throws(() => parseArgs(['watch', '--format', 'xml']), /--format/);
});

test('parseWatchlistContent parses plain text comments, labels, and deduplicates addresses', () => {
  const addrA = '0xAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
  const addrB = '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
  const addrC = '0xcccccccccccccccccccccccccccccccccccccccc';
  const text = [
    '# Tracked Hyperliquid whales',
    '',
    addrA + ' # Top BTC Whale',
    addrA.toLowerCase() + ' # Duplicate ignored',
    addrB + ',ETH Swing Trader',
    addrC + '   SOL Perp Desk',
  ].join('\n');

  const entries = parseWatchlistContent(text, 'whales.txt');
  assert.equal(entries.length, 3);
  assert.deepEqual(entries[0], { address: addrA.toLowerCase(), label: 'Top BTC Whale' });
  assert.deepEqual(entries[1], { address: addrB, label: 'ETH Swing Trader' });
  assert.deepEqual(entries[2], { address: addrC, label: 'SOL Perp Desk' });
});

test('parseWatchlistContent parses JSON arrays and objects and validates addresses', () => {
  const addr1 = '0x111111111111111111111111111111111111abcd';
  const addr2 = '0x2222222222222222222222222222222222222222';

  const fromArray = parseWatchlistContent(
    JSON.stringify([
      addr1,
      { address: '0x' + addr1.slice(2).toUpperCase(), label: 'Desk Alpha' },
      { wallet: addr2, name: 'Desk Beta' },
    ]),
    'whales.json',
  );
  assert.deepEqual(fromArray, [
    { address: addr1, label: 'Desk Alpha' },
    { address: addr2, label: 'Desk Beta' },
  ]);

  const fromObj = parseWatchlistContent(
    JSON.stringify({ wallets: [{ address: addr2, label: 'Vault 2' }] }),
    'whales.json',
  );
  assert.deepEqual(fromObj, [{ address: addr2, label: 'Vault 2' }]);

  assert.throws(() => parseWatchlistContent('# comments only\n\n'), /contains no wallet addresses/);
  assert.throws(() => parseWatchlistContent('0xnotvalid # bad'), /42 character hex address/);
  assert.throws(() => parseWatchlistContent('{bad json'), /Invalid JSON/);
});

test('loadWatchlistFile and mergeWatchlists combine file and CLI addresses', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hl-whale-watchlist-'));
  try {
    const filePath = join(dir, 'wallets.txt');
    const addr1 = '0x1111111111111111111111111111111111111111';
    const addr2 = '0x2222222222222222222222222222222222222222';
    writeFileSync(filePath, addr1 + ' # Whale One\n', 'utf8');

    const fromFile = loadWatchlistFile(filePath);
    const merged = mergeWatchlists(fromFile, [
      { address: '0x' + addr1.slice(2).toUpperCase(), label: null },
      { address: addr2, label: null },
    ]);
    assert.deepEqual(merged, [
      { address: addr1, label: 'Whale One' },
      { address: addr2, label: null },
    ]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('webhook payload formatting, threshold filtering, dry-run callback, and retry behaviour', async () => {
  assert.equal(shouldAlertForNotional(50_000, 50_000), true);
  assert.equal(shouldAlertForNotional(49_999.99, 50_000), false);
  assert.equal(shouldAlertForNotional(Number.NaN, 10_000), false);

  const payload = {
    source: 'hyperliquid-whale-tracker' as const,
    network: 'mainnet' as const,
    kind: 'whale_fill' as const,
    timestamp: '2026-12-21 09:00:00Z',
    summary: 'BTC Open Long $250K',
    data: { coin: 'BTC', notionalUsd: 250_000 },
  };
  const formatted = JSON.parse(formatWebhookBody(payload)) as Record<string, unknown>;
  assert.equal(formatted.content, payload.summary);
  assert.equal(formatted.text, payload.summary);
  assert.equal(formatted.kind, 'whale_fill');

  let dryRunPrinted = '';
  const dryRes = await dispatchWebhook('https://hooks.example.com/whale', payload, {
    live: true,
    dryRun: true,
    onDryRun: (body) => {
      dryRunPrinted = body;
    },
  });
  assert.equal(dryRes.sent, false);
  assert.equal(dryRes.dryRun, true);
  assert.equal(dryRes.attempts, 0);
  assert.ok(dryRunPrinted.includes('BTC Open Long $250K'));

  // Retries on 503 then succeeds on attempt 2.
  let calls = 0;
  const retryFetch: typeof fetch = async () => {
    calls += 1;
    if (calls === 1) {
      return new Response('temporary overload', { status: 503 });
    }
    return new Response(null, { status: 204 });
  };
  const okRes = await dispatchWebhook('https://hooks.example.com/whale', payload, {
    live: true,
    maxRetries: 2,
    retryDelayMs: 0,
    fetchFn: retryFetch,
  });
  assert.equal(okRes.sent, true);
  assert.equal(okRes.status, 204);
  assert.equal(okRes.attempts, 2);

  // Does not retry on 400 client error.
  let badCalls = 0;
  const badFetch: typeof fetch = async () => {
    badCalls += 1;
    return new Response('bad request', { status: 400 });
  };
  await assert.rejects(
    () =>
      dispatchWebhook('https://hooks.example.com/whale', payload, {
        live: true,
        maxRetries: 2,
        retryDelayMs: 0,
        fetchFn: badFetch,
      }),
    /HTTP 400/,
  );
  assert.equal(badCalls, 1);
});

test('structured export formats JSONL and escapes CSV fields accurately', () => {
  assert.equal(resolveExportFormat('/tmp/out.csv'), 'csv');
  assert.equal(resolveExportFormat('/tmp/out.jsonl'), 'jsonl');
  assert.equal(resolveExportFormat('/tmp/out.txt', 'csv'), 'csv');

  assert.equal(formatJsonlLine({ coin: 'BTC', usd: 100 }), '{"coin":"BTC","usd":100}\n');
  assert.equal(escapeCsvField(null), '');
  assert.equal(escapeCsvField('plain'), 'plain');
  assert.equal(escapeCsvField('Desk, "Alpha"'), '"Desk, ""Alpha"""');
  assert.equal(escapeCsvField('line1\nline2'), '"line1\nline2"');

  const row = formatCsvRow(['coin', 'label', 'usd'], {
    coin: 'ETH',
    label: 'Whale, "One"',
    usd: 125000,
  });
  assert.equal(row, 'ETH,"Whale, ""One""",125000\n');

  const dir = mkdtempSync(join(tmpdir(), 'hl-whale-export-'));
  try {
    const csvPath = join(dir, 'nested', 'fills.csv');
    const csvExporter = new StructuredExporter(csvPath, 'csv', ['coin', 'label', 'notionalUsd']);
    csvExporter.append({ coin: 'BTC', label: 'Top, Whale', notionalUsd: 100000 });
    csvExporter.append({ coin: 'SOL', label: null, notionalUsd: 55000 });
    assert.equal(csvExporter.count, 2);

    const csvText = readFileSync(csvPath, 'utf8');
    assert.equal(
      csvText,
      'coin,label,notionalUsd\nBTC,"Top, Whale",100000\nSOL,,55000\n',
    );

    // Re-opening exporter on existing CSV should not duplicate the header row.
    const csvExporter2 = new StructuredExporter(csvPath, 'csv', ['coin', 'label', 'notionalUsd']);
    csvExporter2.append({ coin: 'HYPE', label: 'Desk "B"', notionalUsd: 75000 });
    const csvLines = readFileSync(csvPath, 'utf8').trim().split('\n');
    assert.equal(csvLines.length, 4);
    assert.equal(csvLines[0], 'coin,label,notionalUsd');
    assert.equal(csvLines[3], 'HYPE,"Desk ""B""",75000');

    const jsonlPath = join(dir, 'fills.jsonl');
    const jsonlExporter = new StructuredExporter(jsonlPath, 'jsonl', ['coin', 'notionalUsd']);
    jsonlExporter.append({ coin: 'BTC', notionalUsd: 100000 });
    jsonlExporter.append({ coin: 'ETH', notionalUsd: 80000 });
    const jsonlLines = readFileSync(jsonlPath, 'utf8').trim().split('\n');
    assert.equal(jsonlLines.length, 2);
    assert.deepEqual(JSON.parse(jsonlLines[0] ?? ''), { coin: 'BTC', notionalUsd: 100000 });
    assert.deepEqual(JSON.parse(jsonlLines[1] ?? ''), { coin: 'ETH', notionalUsd: 80000 });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
