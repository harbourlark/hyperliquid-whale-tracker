import type { RestClient } from '@siebly/hyperliquid-api';

export type LedgerClient = Pick<RestClient, 'getUserNonFundingLedgerUpdates'>;
type LedgerUpdate = Awaited<ReturnType<LedgerClient['getUserNonFundingLedgerUpdates']>>[number];

export type LedgerDirection = 'in' | 'out' | 'internal' | 'other';

export interface LedgerEntry {
  wallet: string;
  time: number;
  type: string;
  direction: LedgerDirection;
  token: string | null;
  amount: number | null;
  usd: number | null;
  counterparty: string | null;
  hash: string;
  delta: LedgerUpdate['delta'];
}

export const LEDGER_TYPES: readonly LedgerUpdate['delta']['type'][] = [
  'accountClassTransfer', 'deposit', 'withdraw', 'internalTransfer', 'subAccountTransfer',
  'liquidation', 'rewardsClaim', 'spotTransfer', 'vaultCreate', 'vaultDeposit',
  'vaultDistribution', 'vaultWithdraw', 'vaultLeaderCommission', 'send', 'deployGasAuction',
  'spotGenesis', 'gossipPriorityGasAuction', 'accountActivationGas', 'cStakingTransfer',
  'borrowLend', 'hip3LiquidatorDeposit', 'hip3LiquidatorWithdraw', 'reserveRequestWeight',
  'activateDexAbstraction',
];

const PAGE_SIZE = 2000;
const MAX_PAGES = 20;

function numeric(value: unknown, field: string): number | null {
  if (value === undefined || value === null) return null;
  if ((typeof value !== 'string' && typeof value !== 'number') || String(value).trim() === '') {
    throw new Error('Hyperliquid returned an invalid ledger ' + field);
  }
  const n = Number(value);
  if (!Number.isFinite(n)) throw new Error('Hyperliquid returned an invalid ledger ' + field);
  return n;
}

export function normaliseLedgerEntry(wallet: string, row: LedgerUpdate): LedgerEntry {
  if (!row || !Number.isFinite(row.time) || !row.delta || typeof row.delta.type !== 'string') {
    throw new Error('Hyperliquid returned an invalid ledger entry');
  }
  const d = row.delta as unknown as Record<string, unknown>;
  const self = wallet.toLowerCase();
  const address = (key: string): string | null =>
    typeof d[key] === 'string' ? (d[key] as string).toLowerCase() : null;
  let direction: LedgerDirection = 'other';
  let counterparty: string | null = null;
  let token: string | null = typeof d.token === 'string' ? d.token : null;
  let amount: number | null = null;
  let usd: number | null = null;

  const usdc = (key = 'usdc'): void => {
    token = 'USDC';
    amount = numeric(d[key], key);
    usd = amount;
  };

  switch (row.delta.type) {
    case 'deposit':
      usdc();
      direction = 'in';
      break;
    case 'withdraw':
      usdc();
      direction = 'out';
      break;
    case 'internalTransfer':
    case 'subAccountTransfer':
    case 'spotTransfer':
    case 'send': {
      if (row.delta.type === 'spotTransfer' || row.delta.type === 'send') {
        amount = numeric(d.amount, 'amount');
        usd = numeric(d.usdcValue, 'usdcValue');
      } else {
        usdc();
      }
      const from = address('user');
      const to = address('destination');
      if (from === self && to === self) {
        direction = 'internal';
        counterparty = self;
      } else if (to === self) {
        direction = 'in';
        counterparty = from;
      } else if (from === self) {
        direction = 'out';
        counterparty = to;
      }
      break;
    }
    case 'accountClassTransfer':
      usdc();
      direction = 'internal';
      break;
    case 'vaultCreate':
    case 'vaultDeposit':
    case 'vaultDistribution':
    case 'vaultWithdraw': {
      if (row.delta.type === 'vaultWithdraw') usdc('netWithdrawnUsd');
      else usdc();
      const vault = address('vault');
      const deposits = row.delta.type === 'vaultCreate' || row.delta.type === 'vaultDeposit';
      if (vault === self) {
        direction = deposits ? 'in' : 'out';
        counterparty = address('user');
      } else {
        direction = deposits ? 'out' : 'in';
        counterparty = vault;
      }
      break;
    }
    case 'vaultLeaderCommission':
      usdc();
      direction = 'in';
      counterparty = address('user');
      break;
    case 'reserveRequestWeight':
      usdc();
      direction = 'out';
      break;
    case 'rewardsClaim':
    case 'spotGenesis':
      amount = numeric(d.amount, 'amount');
      direction = 'in';
      break;
    case 'deployGasAuction':
    case 'gossipPriorityGasAuction':
    case 'accountActivationGas':
    case 'activateDexAbstraction':
      amount = numeric(d.amount, 'amount');
      direction = 'out';
      break;
    case 'hip3LiquidatorDeposit':
    case 'hip3LiquidatorWithdraw':
      amount = numeric(d.amount, 'amount');
      break;
    case 'cStakingTransfer':
      amount = numeric(d.amount, 'amount');
      direction = 'internal';
      break;
    case 'borrowLend':
      amount = numeric(d.amount, 'amount');
      if (d.operation === 'borrow' || d.operation === 'withdraw') direction = 'in';
      else if (d.operation === 'repay' || d.operation === 'supply') direction = 'out';
      break;
    case 'liquidation':
      break;
    default:
      break;
  }
  if (usd === null && amount !== null && token === 'USDC') usd = amount;
  return {
    wallet: self,
    time: row.time,
    type: row.delta.type,
    direction,
    token,
    amount,
    usd,
    counterparty,
    hash: row.hash,
    delta: row.delta,
  };
}

export async function downloadLedger(
  client: LedgerClient,
  wallet: string,
  startTime: number,
  endTime: number,
): Promise<LedgerEntry[]> {
  const found = new Map<string, LedgerUpdate>();
  let cursor = startTime;
  const result = (): LedgerEntry[] => [...found.values()]
    .filter((row) => row.time >= startTime && row.time <= endTime)
    .sort((a, b) => b.time - a.time)
    .map((row) => normaliseLedgerEntry(wallet, row));

  for (let page = 0; page < MAX_PAGES; page += 1) {
    const rows = await client.getUserNonFundingLedgerUpdates({ user: wallet, startTime: cursor, endTime });
    if (!Array.isArray(rows)) throw new Error('Hyperliquid returned an invalid ledger response');
    if (rows.length === 0) return result();
    let last = cursor;
    for (const row of rows) {
      if (!row || !Number.isFinite(row.time)) throw new Error('Hyperliquid returned an invalid ledger time');
      last = Math.max(last, row.time);
      found.set(JSON.stringify([row.time, row.hash, row.delta]), row);
    }
    if (rows.length < PAGE_SIZE || last >= endTime) return result();
    // The boundary timestamp is inclusive because several entries can share it.
    if (last <= cursor) {
      throw new Error('Ledger pagination could not continue for ' + wallet + '. Request fewer days.');
    }
    cursor = last;
  }
  throw new Error('Too many ledger pages for ' + wallet + '. Request fewer days.');
}

export interface LedgerSummary {
  wallet: string;
  token: string;
  entries: number;
  received: number;
  sent: number;
  net: number;
  internal: number;
  other: number;
}

export function summariseLedger(entries: LedgerEntry[]): LedgerSummary[] {
  const groups = new Map<string, LedgerSummary>();
  for (const e of entries) {
    if (e.amount === null || e.token === null) continue;
    const key = JSON.stringify([e.wallet, e.token]);
    let s = groups.get(key);
    if (!s) {
      s = { wallet: e.wallet, token: e.token, entries: 0, received: 0, sent: 0, net: 0, internal: 0, other: 0 };
      groups.set(key, s);
    }
    s.entries += 1;
    if (e.direction === 'in') s.received += e.amount;
    else if (e.direction === 'out') s.sent += e.amount;
    else if (e.direction === 'internal') s.internal += e.amount;
    else s.other += e.amount;
    s.net = s.received - s.sent;
  }
  return [...groups.values()].sort((a, b) =>
    a.wallet.localeCompare(b.wallet) || a.token.localeCompare(b.token));
}

export interface LedgerCounterparty {
  wallet: string;
  counterparty: string;
  token: string;
  entries: number;
  received: number;
  sent: number;
  net: number;
}

export function summariseCounterparties(entries: LedgerEntry[]): LedgerCounterparty[] {
  const groups = new Map<string, LedgerCounterparty>();
  for (const e of entries) {
    if (!e.counterparty || e.amount === null || e.token === null) continue;
    if (e.direction !== 'in' && e.direction !== 'out') continue;
    const key = JSON.stringify([e.wallet, e.counterparty, e.token]);
    let s = groups.get(key);
    if (!s) {
      s = { wallet: e.wallet, counterparty: e.counterparty, token: e.token, entries: 0, received: 0, sent: 0, net: 0 };
      groups.set(key, s);
    }
    s.entries += 1;
    if (e.direction === 'in') s.received += e.amount;
    else s.sent += e.amount;
    s.net = s.received - s.sent;
  }
  return [...groups.values()].sort((a, b) =>
    b.entries - a.entries || a.counterparty.localeCompare(b.counterparty) ||
    a.wallet.localeCompare(b.wallet) || a.token.localeCompare(b.token));
}
