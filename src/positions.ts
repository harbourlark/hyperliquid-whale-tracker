import type { PerpAccountSummaryResponse, PerpPosition } from '@siebly/hyperliquid-api';

export interface WhalePositionRisk {
  address: string;
  label: string | null;
  coin: string;
  side: 'LONG' | 'SHORT';
  size: number;
  entryPx: number | null;
  markPx: number | null;
  liquidationPx: number | null;
  distanceToLiqPct: number | null;
  notionalUsd: number;
  unrealisedPnl: number;
  marginUsed: number;
  leverage: number;
  leverageType: string;
}

export interface WalletOverview {
  address: string;
  accountValue: number;
  totalNotionalUsd: number;
  totalMarginUsed: number;
  marginRatioPct: number;
  withdrawable: number;
  positions: WhalePositionRisk[];
}

function parseNum(value: string | number | null | undefined): number | null {
  if (value === null || value === undefined) {
    return null;
  }
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) ? n : null;
}

/**
 * Computes percentage distance from the current mark price to the liquidation price.
 * Positive values indicate remaining buffer before liquidation.
 */
export function computeLiquidationDistancePct(
  side: 'LONG' | 'SHORT',
  markPx: number | null,
  liquidationPx: number | null,
): number | null {
  if (markPx === null || liquidationPx === null || markPx <= 0 || liquidationPx <= 0) {
    return null;
  }
  if (side === 'LONG') {
    return ((markPx - liquidationPx) / markPx) * 100;
  }
  return ((liquidationPx - markPx) / markPx) * 100;
}

export function extractPositionRisks(
  address: string,
  label: string | null,
  summary: PerpAccountSummaryResponse,
  mids: Record<string, string>,
): WhalePositionRisk[] {
  const results: WhalePositionRisk[] = [];
  for (const item of summary.assetPositions) {
    const pos: PerpPosition = item.position;
    const szi = parseNum(pos.szi) ?? 0;
    if (szi === 0) {
      continue;
    }
    const side: 'LONG' | 'SHORT' = szi > 0 ? 'LONG' : 'SHORT';
    const absSize = Math.abs(szi);
    const entryPx = parseNum(pos.entryPx);
    const notionalUsd = Math.abs(parseNum(pos.positionValue) ?? 0);
    const midFromBook = parseNum(mids[pos.coin]);
    const impliedMark = absSize > 0 && notionalUsd > 0 ? notionalUsd / absSize : null;
    const markPx = midFromBook ?? impliedMark;
    const liquidationPx = parseNum(pos.liquidationPx);
    const distanceToLiqPct = computeLiquidationDistancePct(side, markPx, liquidationPx);

    results.push({
      address: address.toLowerCase(),
      label,
      coin: pos.coin,
      side,
      size: absSize,
      entryPx,
      markPx,
      liquidationPx,
      distanceToLiqPct,
      notionalUsd,
      unrealisedPnl: parseNum(pos.unrealizedPnl) ?? 0,
      marginUsed: parseNum(pos.marginUsed) ?? 0,
      leverage: pos.leverage.value,
      leverageType: pos.leverage.type,
    });
  }
  return results;
}

export function buildWalletOverview(
  address: string,
  summary: PerpAccountSummaryResponse,
  mids: Record<string, string>,
): WalletOverview {
  const accountValue = parseNum(summary.marginSummary.accountValue) ?? 0;
  const totalNotionalUsd = parseNum(summary.marginSummary.totalNtlPos) ?? 0;
  const totalMarginUsed = parseNum(summary.marginSummary.totalMarginUsed) ?? 0;
  const withdrawable = parseNum(summary.withdrawable) ?? 0;
  const marginRatioPct = accountValue > 0 ? (totalMarginUsed / accountValue) * 100 : 0;
  const positions = extractPositionRisks(address, null, summary, mids);
  positions.sort((a, b) => b.notionalUsd - a.notionalUsd);

  return {
    address: address.toLowerCase(),
    accountValue,
    totalNotionalUsd,
    totalMarginUsed,
    marginRatioPct,
    withdrawable,
    positions,
  };
}

export interface LiquidationFilter {
  minNotional: number;
  maxDistancePct: number;
  limit: number;
}

export function rankLiquidationRisks(
  positions: WhalePositionRisk[],
  filter: LiquidationFilter,
): WhalePositionRisk[] {
  const matched = positions.filter(
    (pos) =>
      pos.notionalUsd >= filter.minNotional &&
      pos.distanceToLiqPct !== null &&
      pos.distanceToLiqPct >= 0 &&
      pos.distanceToLiqPct <= filter.maxDistancePct,
  );
  matched.sort((a, b) => {
    const da = a.distanceToLiqPct ?? Number.POSITIVE_INFINITY;
    const db = b.distanceToLiqPct ?? Number.POSITIVE_INFINITY;
    if (da !== db) {
      return da - db;
    }
    return b.notionalUsd - a.notionalUsd;
  });
  return matched.slice(0, filter.limit);
}
