import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FrontendOpenOrder, TwapHistoryEntry } from '@siebly/hyperliquid-api';
import { parseArgs } from '../src/args.js';
import {
  captureOrders, compareOrders, loadOrdersSnapshot, saveOrdersSnapshot, summariseOrders,
  type OrdersClient, type OrdersSnapshot,
} from '../src/orders.js';

const wallet = { address: '0x0000000000000000000000000000000000000001', label: 'Whale' };
const second = { address: '0x0000000000000000000000000000000000000002', label: null };

function order(oid: number, extra: Partial<FrontendOpenOrder> = {}): FrontendOpenOrder {
  return {
    coin: 'BTC', side: 'B', limitPx: '100', sz: '2', origSz: '3', oid,
    timestamp: 1_800_000_000_000, triggerCondition: 'N/A', isTrigger: false,
    triggerPx: '0', isPositionTpsl: false, reduceOnly: false, orderType: 'Limit', ...extra,
  };
}

function client(overrides: Partial<OrdersClient> = {}): OrdersClient {
  return {
    getFrontendOpenOrders: async () => [],
    getOrderHistory: async () => [],
    getTwapHistory: async () => [],
    getAllMids: async (params) => { const mids: Record<string, string> = params?.dex === "xyz" ? { "xyz:TSLA": "200" } : { BTC: "100" }; return mids; },
    ...overrides,
  };
}

test('orders command parses filters, defaults and invalid combinations', () => {
  const parsed = parseArgs([
    'orders', '--address', wallet.address, '--mode', 'history', '--status', 'filled,canceled',
    '--coins', 'BTC,xyz:TSLA', '--side', 'sell', '--testnet', '--json',
  ]);
  assert.equal(parsed.command, 'orders');
  if (parsed.command === 'orders') {
    assert.deepEqual(parsed.coins, ['btc', 'xyz:tsla']);
    assert.equal(parsed.sort, 'recent');
    assert.equal(parsed.testnet, true);
    assert.deepEqual(parsed.statuses, ['filled', 'canceled']);
  }
  for (const args of [
    ['--mode', 'bad'], ['--wallets', 'bad'], ['--side', 'long'], ['--unknown', 'x'],
    ['--status', 'filled'], ['--mode', 'twap', '--snapshot', 'x'], ['--update'],
    ['--dexes', 'xyz', '--all-dexes'], ['--format', 'csv'], ['--live'],
    ['--top', '2', '--address', wallet.address], ['--export', 'changes', '--out', 'x'],
  ]) assert.throws(() => parseArgs(['orders', ...args]), args.join(' '));
});

test('open orders include HIP-3 markets and nested triggers without duplicating children', async () => {
  const child = order(2, {
    side: 'A', isTrigger: true, triggerPx: '90', triggerCondition: 'Price below 90',
    reduceOnly: true, orderType: 'Stop Market',
  });
  const captured = await captureOrders(client({
    getFrontendOpenOrders: async (params) => params?.dex === 'xyz'
      ? [order(3, { coin: 'xyz:TSLA', limitPx: '210', side: 'A' })]
      : [order(1, { children: [child] }), child],
  }), [wallet, second], ['', 'xyz'], 'open');
  assert.equal(captured.orders.length, 6);
  assert.equal(captured.orders.find((o) => o.id === 2)?.parentId, 1);
  assert.equal(captured.orders.find((o) => o.coin === 'xyz:TSLA')?.distancePct, 5);
  const btc = summariseOrders(captured.orders).find((s) => s.coin === 'BTC');
  assert.equal(btc?.buyNotional, 400);
  assert.equal(btc?.triggerNotional, 360);
  assert.equal(btc?.wallets, 2);
});

test('history and TWAP modes retain the latest status of each order', async () => {
  const state = {
    coin: 'BTC', executedNtl: '100', executedSz: '1', minutes: 30, randomize: false,
    reduceOnly: false, side: 'B' as const, sz: '3', timestamp: 1_800_000_000_000, user: wallet.address,
  };
  const twaps: TwapHistoryEntry[] = [
    { time: 1_800_000_010, state, status: { status: 'activated' }, twapId: 5 },
    { time: 1_800_000_020_000, state, status: { status: 'finished' }, twapId: 5 },
  ];
  const mock = client({
    getOrderHistory: async () => [
      { order: order(1, { sz: '0' }), status: 'filled', statusTimestamp: 1_800_000_002_000 },
      { order: order(1), status: 'open', statusTimestamp: 1_800_000_000_000 },
      { order: order(2, { coin: 'xyz:TSLA' }), status: 'canceled', statusTimestamp: 1_800_000_001_000 },
    ],
    getTwapHistory: async () => twaps,
  });
  const history = await captureOrders(mock, [wallet], [''], 'history');
  assert.deepEqual(history.orders.map((o) => [o.id, o.status]), [[1, 'filled'], [2, 'canceled']]);
  assert.equal(history.orders[0]?.notional, 300);
  assert.deepEqual((await captureOrders(mock, [wallet], ['xyz'], 'history', true)).orders.map((o) => o.id), [2]);
  const twap = await captureOrders(mock, [wallet], [''], 'twap');
  assert.equal(twap.orders.length, 1);
  assert.equal(twap.orders[0]?.status, 'finished');
  assert.equal(twap.orders[0]?.remainingSize, 2);
});

test('order snapshots report changes and exclude unavailable wallet data', async () => {
  const first = await captureOrders(client({
    getFrontendOpenOrders: async () => [order(1), order(2), order(3)],
  }), [wallet, second], [''], 'open');
  const snapshot: OrdersSnapshot = {
    version: 1, capturedAt: first.capturedAt, network: 'mainnet',
    wallets: [wallet, second], dexes: [''], orders: first.orders,
  };
  const dir = mkdtempSync(join(tmpdir(), 'whale-orders-'));
  try {
    const file = join(dir, 'orders.json');
    saveOrdersSnapshot(file, snapshot);
    const loaded = loadOrdersSnapshot(file);
    assert.deepEqual(loaded, snapshot);
    const next = await captureOrders(client({
      getFrontendOpenOrders: async (params) => {
        if (params?.user === second.address) throw new Error('unavailable');
        return [order(1, { sz: '1' }), order(2), order(4)];
      },
      getAllMids: async () => ({ BTC: '120' }),
    }), [wallet, second], [''], 'open');
    const result = compareOrders(loaded, next);
    assert.deepEqual(result.changes.map((c) => [c.id, c.change]).sort(), [
      [1, 'changed'], [3, 'removed'], [4, 'added'],
    ]);
    assert.deepEqual(result.skipped, [{ wallet: second.address, dex: '' }]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
