import assert from 'node:assert/strict';
import test from 'node:test';
import { parseArgs } from '../src/args.js';
import { filterLedger } from '../src/commands/ledger.js';
import {
  downloadLedger, normaliseLedgerEntry, summariseCounterparties, summariseLedger,
  type LedgerClient, type LedgerEntry,
} from '../src/ledger.js';

type Row = Awaited<ReturnType<LedgerClient['getUserNonFundingLedgerUpdates']>>[number];

const wallet = '0x0000000000000000000000000000000000000001';
const other = '0x0000000000000000000000000000000000000002';

function row(time: number, delta: Row['delta'], hash = '0x' + time): Row {
  return { time, hash, delta };
}

test('ledger entries classify transfers, vault movements and separate tokens', () => {
  const entries: LedgerEntry[] = [
    row(1, { type: 'deposit', usdc: '100' }),
    row(2, { type: 'withdraw', usdc: '30', fee: '1', nonce: 1 }),
    row(3, { type: 'internalTransfer', user: wallet, destination: other.toUpperCase().replace('0X', '0x'), usdc: '20', fee: '0' }),
    row(4, { type: 'spotTransfer', user: other, destination: wallet, token: 'HYPE', amount: '4', usdcValue: '160', fee: '0' }),
    row(5, { type: 'accountClassTransfer', usdc: '50', toPerp: true }),
    row(6, { type: 'vaultDeposit', vault: other, usdc: '10' }),
    row(7, { type: 'liquidation', accountValue: '0', leverageType: 'Cross', liquidatedPositions: [{ coin: 'BTC', szi: '1' }] }),
  ].map((r) => normaliseLedgerEntry(wallet, r));

  assert.deepEqual(entries.map((e) => e.direction), ['in', 'out', 'out', 'in', 'internal', 'out', 'other']);
  assert.deepEqual(summariseLedger(entries), [
    { wallet, token: 'HYPE', entries: 1, received: 4, sent: 0, net: 4, internal: 0, other: 0 },
    { wallet, token: 'USDC', entries: 5, received: 100, sent: 60, net: 40, internal: 50, other: 0 },
  ]);
  assert.equal(summariseCounterparties(entries).length, 2);

  const vaultView = normaliseLedgerEntry(other, row(8, {
    type: 'vaultWithdraw', vault: other, user: wallet, netWithdrawnUsd: '9',
    requestedUsd: '10', commission: '1', closingCost: '0', basis: '8',
  }));
  assert.equal(vaultView.direction, 'out');
  assert.equal(vaultView.counterparty, wallet);
  assert.equal(vaultView.amount, 9);
  const receiverView = normaliseLedgerEntry(vaultView.wallet, row(9, {
    type: 'send', user: other, destination: other, sourceDex: 'spot', destinationDex: '',
    token: 'USDC', amount: '5', usdcValue: '5', fee: '0', feeToken: '', nativeTokenFee: '0', nonce: 1,
  }));
  assert.equal(receiverView.direction, 'internal');
});

test('ledger pagination retains distinct entries at overlapping timestamps', async () => {
  const all: Row[] = Array.from({ length: 1999 }, (_, i) => row(i + 1, { type: 'deposit', usdc: '1' }));
  all.push(
    row(2000, { type: 'deposit', usdc: '2' }),
    row(2000, { type: 'deposit', usdc: '3' }),
    row(2001, { type: 'deposit', usdc: '4' }),
  );
  let requests = 0;
  const entries = await downloadLedger({
    async getUserNonFundingLedgerUpdates(params) {
      requests += 1;
      assert.equal(params?.user, wallet);
      return all.filter((r) => r.time >= (params?.startTime ?? 0) && r.time <= (params?.endTime ?? Infinity)).slice(0, 2000);
    },
  }, wallet, 1, 3000);
  assert.equal(requests, 2);
  assert.equal(entries.length, 2002);
  assert.equal(entries[0]?.time, 2001);
  assert.equal(entries.filter((e) => e.time === 2000).length, 2);

  await assert.rejects(downloadLedger({
    async getUserNonFundingLedgerUpdates() {
      return Array.from({ length: 2000 }, (_, i) => row(10, { type: 'deposit', usdc: String(i + 1) }));
    },
  }, wallet, 10, 100), /could not continue/);
});

test('ledger options filter by type, token, direction, counterparty and USD value', () => {
  const options = parseArgs([
    'ledger', '--address', wallet, '--days', '30', '--types', 'spottransfer',
    '--tokens', 'hype', '--direction', 'in', '--counterparty', other, '--min-usd', '100',
  ]);
  assert.equal(options.command, 'ledger');
  if (options.command !== 'ledger') return;
  const entries = [
    row(1, { type: 'spotTransfer', user: other, destination: wallet, token: 'HYPE', amount: '4', usdcValue: '160', fee: '0' }),
    row(2, { type: 'spotTransfer', user: other, destination: wallet, token: 'HYPE', amount: '1', usdcValue: '40', fee: '0' }),
    row(3, { type: 'spotTransfer', user: wallet, destination: other, token: 'HYPE', amount: '4', usdcValue: '160', fee: '0' }),
    row(4, { type: 'deposit', usdc: '500' }),
    row(5, { type: 'rewardsClaim', token: 'HYPE', amount: '10' }),
  ].map((r) => normaliseLedgerEntry(wallet, r));
  assert.deepEqual(filterLedger(entries, options).map((e) => e.time), [1]);

  assert.throws(() => parseArgs(['ledger', '--days', '366']), /--days/);
  assert.throws(() => parseArgs(['ledger', '--types', 'unknown']), /Unknown ledger type/);
  assert.throws(() => parseArgs(['ledger', '--direction', 'buy']), /--direction/);
  assert.throws(() => parseArgs(['ledger', '--counterparty', 'invalid']), /--counterparty/);
  assert.throws(() => parseArgs(['ledger', '--format', 'csv']), /--format requires --out/);
  assert.throws(() => parseArgs(['ledger', '--export', 'summary']), /--export requires --out/);
  assert.throws(() => parseArgs(['ledger', '--live']), /Unknown option/);
});
