import { normaliseAddress, parseAddressList } from './client.js';
import type { ExportFormat } from './export.js';
import { LEDGER_TYPES, type LedgerDirection } from './ledger.js';

export interface LedgerOptions {
  command: 'ledger';
  testnet: boolean;
  json: boolean;
  addresses: string[];
  walletsFile?: string;
  days: number;
  types: string[];
  tokens: string[];
  direction?: LedgerDirection;
  counterparty?: string;
  minUsd: number;
  limit: number;
  exportData: 'entries' | 'summary' | 'counterparties';
  out?: string;
  format?: ExportFormat;
}

export function parseLedgerArgs(rest: string[]): LedgerOptions {
  const allowed = new Set([
    '--address', '--addresses', '--wallets', '--wallets-file', '--days', '--types',
    '--tokens', '--direction', '--counterparty', '--min-usd', '--limit', '--export',
    '--out', '--format',
  ]);
  const values = new Map<string, string>();
  const flags = new Set<string>();
  for (let i = 0; i < rest.length; i++) {
    const flag = rest[i] ?? '';
    if (flag === '--json' || flag === '--testnet') {
      flags.add(flag);
      continue;
    }
    if (!allowed.has(flag)) throw new Error('Unknown option for ledger: ' + flag);
    if (values.has(flag)) throw new Error('Repeated option for ledger: ' + flag);
    const value = rest[++i];
    if (!value || value.startsWith('--')) throw new Error('Missing value for ' + flag);
    values.set(flag, value);
  }
  const list = (flag: string): string[] => {
    const raw = values.get(flag);
    if (raw === undefined) return [];
    const items = [...new Set(raw.split(',').map((s) => s.trim()).filter(Boolean))];
    if (!items.length) throw new Error(flag + ' must include at least one value');
    return items;
  };
  const integer = (flag: string, fallback: number, max: number): number => {
    const raw = values.get(flag);
    if (raw === undefined) return fallback;
    const n = Number(raw);
    if (!/^[0-9]+$/.test(raw) || !Number.isSafeInteger(n) || n < 1 || n > max) {
      throw new Error(flag + ' must be an integer between 1 and ' + max);
    }
    return n;
  };
  const types = list('--types').map((value) => {
    const found = LEDGER_TYPES.find((type) => type.toLowerCase() === value.toLowerCase());
    if (!found) throw new Error('Unknown ledger type: ' + value + '. Use one of: ' + LEDGER_TYPES.join(', '));
    return found;
  });
  const direction = values.get('--direction');
  if (direction !== undefined && !['in', 'out', 'internal', 'other'].includes(direction)) {
    throw new Error('--direction must be one of: in, out, internal, other');
  }
  const minRaw = values.get('--min-usd');
  const minUsd = minRaw === undefined ? 0 : Number(minRaw);
  if (!Number.isFinite(minUsd) || minUsd < 0 || (minRaw !== undefined && minRaw.trim() === '')) {
    throw new Error('--min-usd must be a non-negative number');
  }
  const exportData = values.get('--export') ?? 'entries';
  if (exportData !== 'entries' && exportData !== 'summary' && exportData !== 'counterparties') {
    throw new Error('--export must be one of: entries, summary, counterparties');
  }
  const out = values.get('--out');
  const format = values.get('--format');
  if (format !== undefined && format !== 'jsonl' && format !== 'csv') {
    throw new Error('--format must be one of: jsonl, csv');
  }
  if (format && !out) throw new Error('--format requires --out');
  if (values.has('--export') && !out) throw new Error('--export requires --out');
  const addresses = [...new Set(['--address', '--addresses', '--wallets'].flatMap((flag) => {
    const value = values.get(flag);
    return value === undefined ? [] : parseAddressList(value);
  }))];
  const walletsFile = values.get('--wallets-file');
  const counterparty = values.get('--counterparty');
  return {
    command: 'ledger',
    testnet: flags.has('--testnet'),
    json: flags.has('--json'),
    addresses,
    ...(walletsFile ? { walletsFile } : {}),
    days: integer('--days', 7, 365),
    types: [...new Set(types)],
    tokens: list('--tokens').map((t) => t.toUpperCase()),
    ...(direction ? { direction: direction as LedgerDirection } : {}),
    ...(counterparty ? { counterparty: normaliseAddress(counterparty, '--counterparty') } : {}),
    minUsd,
    limit: integer('--limit', 25, 100_000),
    exportData,
    ...(out ? { out } : {}),
    ...(format ? { format } : {}),
  };
}
