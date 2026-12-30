import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import type { PerpAccountSummaryResponse } from '@siebly/hyperliquid-api';
import { parseArgs } from '../src/args.js';
import {
  aggregateExposure,
  captureExposure,
  compareExposure,
  loadExposureSnapshot,
  saveExposureSnapshot,
  type ExposureClient,
} from '../src/exposure.js';

const alice = '0x0000000000000000000000000000000000000001';
const bob = '0x0000000000000000000000000000000000000002';
const wallets = [{ address: alice, label: 'Alice' }, { address: bob, label: 'Bob' }];

type Holding = [coin: string, size: number, price: number];

function clientWith(data: Record<string, Holding[]>, fail = new Set<string>()): ExposureClient {
  return {
    async getPerpAccountSummary(params) {
      const key = (params?.user ?? '') + ':' + (params?.dex ?? '');
      if (fail.has(key)) throw new Error('rate limited');
      return {
        assetPositions: (data[key] ?? []).map(([coin, size, price]) => ({
          type: 'oneWay',
          position: {
            coin,
            szi: String(size),
            positionValue: String(Math.abs(size * price)),
            entryPx: String(price),
            unrealizedPnl: '5',
            liquidationPx: null,
            marginUsed: '0',
            maxLeverage: 10,
            returnOnEquity: '0',
            leverage: { type: 'cross', value: 2 },
            cumFunding: { allTime: '0', sinceOpen: '0', sinceChange: '0' },
          },
        })),
      } as unknown as PerpAccountSummaryResponse;
    },
  };
}

test('exposure aggregates long and short positions by perpetual market', async () => {
  const snapshot = await captureExposure(clientWith({
    [alice + ':']: [['BTC', 2, 100]],
    [bob + ':']: [['BTC', -1, 100]],
    [alice + ':xyz']: [['xyz:TSLA', 3, 10]],
  }), 'mainnet', wallets, ['', 'xyz']);
  const markets = aggregateExposure(snapshot.positions);
  assert.equal(markets.length, 2);
  const btc = markets[0];
  assert.ok(btc);
  assert.equal(btc.coin, 'BTC');
  assert.equal(btc.longUsd, 200);
  assert.equal(btc.shortUsd, 100);
  assert.equal(btc.netUsd, 100);
  assert.equal(btc.grossUsd, 300);
  assert.equal(btc.netSize, 1);
  assert.equal(btc.longWallets, 1);
  assert.equal(btc.shortWallets, 1);
  assert.equal(markets[1]?.dex, 'xyz');
});

test('exposure comparison detects opened, closed, resized and flipped positions', async () => {
  const before = await captureExposure(clientWith({
    [alice + ':']: [['BTC', 2, 100], ['ETH', -3, 10], ['SOL', 1, 20], ['HYPE', 4, 5], ['DOGE', 1, 1]],
  }), 'mainnet', wallets, ['']);
  const after = await captureExposure(clientWith({
    [alice + ':']: [['BTC', 3, 110], ['ETH', -1, 10], ['SOL', -2, 20], ['AVAX', 1, 30], ['DOGE', 1, 2]],
  }), 'mainnet', wallets, ['']);
  const result = compareExposure(before, after);
  const kinds = Object.fromEntries(result.changes.map((c) => [c.coin, c.change]));
  assert.deepEqual(kinds, {
    BTC: 'increased', ETH: 'decreased', SOL: 'flipped', HYPE: 'closed', AVAX: 'opened',
  });
  assert.equal(result.changes.find((c) => c.coin === 'SOL')?.changeUsd, 60);
  assert.equal(result.changes[0]?.coin, 'BTC');
  assert.throws(() => compareExposure(before, { ...after, network: 'testnet' }), /different networks/);
});

test('failed exposure requests are not reported as closed positions', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'whale-exposure-'));
  try {
    const file = join(dir, 'snapshot.json');
    const data = { [alice + ':']: [['BTC', 2, 100]] as Holding[], [bob + ':']: [['ETH', 1, 10]] as Holding[] };
    const before = await captureExposure(clientWith(data), 'mainnet', wallets, ['']);
    saveExposureSnapshot(file, before);
    const saved = readFileSync(file, 'utf8');
    const after = await captureExposure(clientWith({}, new Set([alice + ':'])), 'mainnet', wallets, ['']);
    const result = compareExposure(loadExposureSnapshot(file), after);
    assert.deepEqual(result.changes.map((c) => [c.address, c.change]), [[bob, 'closed']]);
    assert.deepEqual(result.skipped, [{ address: alice, dex: '' }]);
    assert.throws(() => saveExposureSnapshot(file, after), /incomplete/);
    assert.equal(readFileSync(file, 'utf8'), saved);
    writeFileSync(file, '{"wallets":[]}');
    assert.throws(() => loadExposureSnapshot(file), /not a valid/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('exposure arguments support snapshots, HIP-3 DEXs and filters', () => {
  const initial = parseArgs(['exposure']);
  assert.equal(initial.command, 'exposure');
  if (initial.command !== 'exposure') return;
  assert.equal(initial.top, 10);
  assert.equal(initial.selectionProvided, false);
  const parsed = parseArgs([
    'exposure', '--wallets', alice + ',' + bob, '--all-dexes', '--snapshot', 'whales.json',
    '--update', '--coins', 'BTC,xyz:TSLA', '--min-usd', '1000', '--out', 'changes.csv', '--export', 'changes',
  ]);
  assert.ok(parsed.command === 'exposure');
  if (parsed.command !== 'exposure') return;
  assert.deepEqual(parsed.addresses, [alice, bob]);
  assert.equal(parsed.allDexes, true);
  assert.equal(parsed.update, true);
  assert.equal(parsed.exportData, 'changes');
  assert.throws(() => parseArgs(['exposure', '--dexes', 'xyz', '--all-dexes']), /either/);
  assert.throws(() => parseArgs(['exposure', '--live']), /read-only/);
  assert.throws(() => parseArgs(['exposure', '--unknown', '1']), /Unknown option/);
});
