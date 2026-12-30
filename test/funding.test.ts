import assert from 'node:assert/strict';
import test from 'node:test';
import type { UserFunding } from '@siebly/hyperliquid-api';
import { parseArgs } from '../src/args.js';
import { downloadFunding, summariseFunding } from '../src/funding.js';

const wallet = '0x0000000000000000000000000000000000000001';
function payment(time: number, coin: string, usdc: string): UserFunding {
  return { time, hash: '0x0', delta: { type: 'funding', coin, usdc, szi: '1', fundingRate: '0.0001', nSamples: null } };
}

test('funding options preserve HIP-3 market names and reject invalid input', () => {
  const options = parseArgs(['funding', '--address', wallet, '--days', '14', '--coins', 'btc,XYZ:tsla', '--details']);
  assert.equal(options.command, 'funding');
  if (options.command === 'funding') {
    assert.deepEqual(options.coins, ['BTC', 'xyz:TSLA']);
    assert.equal(options.days, 14);
    assert.equal(options.details, true);
  }
  assert.throws(() => parseArgs(['funding', '--days', '91']), /--days/);
  assert.throws(() => parseArgs(['funding', '--unknown', '1']), /Unknown option/);
  assert.throws(() => parseArgs(['funding', '--format', 'csv']), /--format requires --out/);
});

test('funding pagination keeps overlapping timestamps and removes duplicates', async () => {
  const all = Array.from({ length: 499 }, (_, i) => payment(i + 1, 'BTC', '-1'));
  all.push(payment(500, 'BTC', '2'), payment(500, 'ETH', '3'), payment(501, 'BTC', '4'));
  let requests = 0;
  const rows = await downloadFunding({
    async getUserFundingHistory(params) {
      requests += 1;
      return all.filter((p) => p.time >= (params?.startTime ?? 0) && p.time <= (params?.endTime ?? Infinity)).slice(0, 500);
    },
  }, wallet, 1, 600);
  assert.equal(requests, 2);
  assert.equal(rows.length, 502);
  const totals = summariseFunding(rows);
  assert.deepEqual(totals.find((t) => t.coin === 'BTC'), {
    wallet, coin: 'BTC', payments: 501, received: 6, paid: 499, net: -493,
  });
});

test('funding pagination fails when it cannot make progress', async () => {
  await assert.rejects(
    downloadFunding({
      async getUserFundingHistory() {
        return Array.from({ length: 500 }, (_, i) => payment(10, 'C' + i, '1'));
      },
    }, wallet, 10, 100),
    /could not continue/,
  );
});
