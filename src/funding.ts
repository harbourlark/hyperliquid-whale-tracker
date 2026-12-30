import type { RestClient, UserFunding } from '@siebly/hyperliquid-api';

export type FundingClient = Pick<RestClient, 'getUserFundingHistory'>;

export interface FundingPayment {
  wallet: string;
  time: number;
  coin: string;
  amount: number;
  positionSize: number;
  fundingRate: number;
}

export interface FundingTotal {
  wallet: string;
  coin: string;
  payments: number;
  received: number;
  paid: number;
  net: number;
}

const PAGE_SIZE = 500;
const MAX_PAGES = 100;

function numeric(value: string, field: string): number {
  const n = Number(value);
  if (value.trim() === '' || !Number.isFinite(n)) {
    throw new Error('Hyperliquid returned an invalid funding ' + field);
  }
  return n;
}

export async function downloadFunding(
  client: FundingClient,
  wallet: string,
  startTime: number,
  endTime: number,
): Promise<FundingPayment[]> {
  const found = new Map<string, FundingPayment>();
  let cursor = startTime;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const rows: UserFunding[] = await client.getUserFundingHistory({
      user: wallet,
      startTime: cursor,
      endTime,
    });
    if (!Array.isArray(rows)) throw new Error('Hyperliquid returned an invalid funding response');
    if (rows.length === 0) return [...found.values()].sort((a, b) => a.time - b.time);
    let last = cursor;
    for (const row of rows) {
      if (!Number.isFinite(row.time)) throw new Error('Hyperliquid returned an invalid funding time');
      last = Math.max(last, row.time);
      if (row.time < startTime || row.time > endTime) continue;
      const d = row.delta;
      const key = JSON.stringify([row.time, d.coin, row.hash]);
      found.set(key, {
        wallet,
        time: row.time,
        coin: d.coin,
        amount: numeric(d.usdc, 'amount'),
        positionSize: numeric(d.szi, 'position size'),
        fundingRate: numeric(d.fundingRate, 'rate'),
      });
    }
    if (rows.length < PAGE_SIZE || last >= endTime) {
      return [...found.values()].sort((a, b) => a.time - b.time);
    }
    // Inclusive timestamps preserve other payments made in the same millisecond.
    if (last <= cursor) {
      throw new Error('Funding pagination could not continue for ' + wallet + '. Request fewer days.');
    }
    cursor = last;
  }
  throw new Error('Too many funding pages for ' + wallet + '. Request fewer days.');
}

export function summariseFunding(payments: FundingPayment[]): FundingTotal[] {
  const totals = new Map<string, FundingTotal>();
  for (const p of payments) {
    const key = JSON.stringify([p.wallet, p.coin]);
    let total = totals.get(key);
    if (!total) {
      total = { wallet: p.wallet, coin: p.coin, payments: 0, received: 0, paid: 0, net: 0 };
      totals.set(key, total);
    }
    total.payments += 1;
    if (p.amount >= 0) total.received += p.amount;
    else total.paid -= p.amount;
    total.net += p.amount;
  }
  return [...totals.values()].sort(
    (a, b) => Math.abs(b.net) - Math.abs(a.net) || a.coin.localeCompare(b.coin) || a.wallet.localeCompare(b.wallet),
  );
}
