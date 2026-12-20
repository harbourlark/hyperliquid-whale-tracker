export function formatUsd(value: number, decimals = 2): string {
  const sign = value < 0 ? '-' : '';
  const abs = Math.abs(value);
  return sign + '$' + abs.toLocaleString('en-GB', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
}

export function formatCompactUsd(value: number): string {
  const sign = value < 0 ? '-' : '';
  const abs = Math.abs(value);
  if (abs >= 1_000_000_000) {
    return sign + '$' + (abs / 1_000_000_000).toFixed(2) + 'B';
  }
  if (abs >= 1_000_000) {
    return sign + '$' + (abs / 1_000_000).toFixed(2) + 'M';
  }
  if (abs >= 1_000) {
    return sign + '$' + (abs / 1_000).toFixed(1) + 'K';
  }
  return sign + '$' + abs.toFixed(2);
}

export function formatPrice(value: number | null): string {
  if (value === null || !Number.isFinite(value)) {
    return '-';
  }
  const abs = Math.abs(value);
  if (abs >= 1000) {
    return value.toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }
  if (abs >= 1) {
    return value.toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 4 });
  }
  return value.toLocaleString('en-GB', { minimumFractionDigits: 4, maximumFractionDigits: 6 });
}

export function formatSize(value: number): string {
  const abs = Math.abs(value);
  if (abs >= 1000) {
    return value.toLocaleString('en-GB', { maximumFractionDigits: 2 });
  }
  if (abs >= 1) {
    return value.toLocaleString('en-GB', { maximumFractionDigits: 4 });
  }
  return value.toLocaleString('en-GB', { maximumFractionDigits: 6 });
}

export function formatPercent(value: number | null, decimals = 2): string {
  if (value === null || !Number.isFinite(value)) {
    return '-';
  }
  return value.toFixed(decimals) + '%';
}

export function shortAddress(address: string): string {
  if (address.length <= 12) {
    return address;
  }
  return address.slice(0, 6) + '...' + address.slice(-4);
}

export function formatTimeIso(timestampMs: number): string {
  return new Date(timestampMs).toISOString().replace('T', ' ').slice(0, 19) + 'Z';
}
