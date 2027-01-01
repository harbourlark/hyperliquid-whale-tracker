import type { ExportFormat } from './export.js';
import type { OrderMode } from './orders.js';
import { parseAddressList } from './client.js';

export interface OrdersOptions {
  command: 'orders';
  testnet: boolean;
  json: boolean;
  mode: OrderMode;
  addresses: string[];
  walletsFile?: string;
  top: number;
  dexes: string[];
  allDexes: boolean;
  selectionProvided: boolean;
  coins: string[];
  statuses: string[];
  side?: 'buy' | 'sell';
  minUsd: number;
  sort: 'size' | 'recent' | 'distance';
  limit: number;
  snapshot?: string;
  update: boolean;
  out?: string;
  format?: ExportFormat;
  exportData: 'orders' | 'changes';
}

function list(raw: string | undefined, flag: string): string[] {
  if (raw === undefined) return [];
  const items = [...new Set(raw.split(',').map((s) => s.trim()).filter(Boolean))];
  if (!items.length) throw new Error(flag + ' must include at least one value');
  return items;
}

export function parseOrdersArgs(rest: string[]): OrdersOptions {
  const allowed = new Set([
    '--mode', '--wallets', '--addresses', '--address', '--wallets-file', '--top',
    '--dexes', '--coins', '--status', '--side', '--min-usd', '--sort', '--limit',
    '--snapshot', '--out', '--format', '--export',
  ]);
  const values = new Map<string, string>();
  const flags = new Set<string>();
  for (let i = 0; i < rest.length; i++) {
    const token = rest[i] ?? '';
    if (['--testnet', '--json', '--all-dexes', '--update'].includes(token)) {
      flags.add(token);
      continue;
    }
    if (!allowed.has(token)) throw new Error('Unknown option for orders: ' + token);
    if (values.has(token)) throw new Error('Repeated option for orders: ' + token);
    const value = rest[++i];
    if (!value || value.startsWith('--')) throw new Error('Missing value for ' + token);
    values.set(token, value);
  }
  const mode = values.get('--mode') ?? 'open';
  if (mode !== 'open' && mode !== 'history' && mode !== 'twap') throw new Error('--mode must be one of: open, history, twap');
  const addresses = [...new Set(['--wallets', '--addresses', '--address'].flatMap((flag) => {
    const raw = values.get(flag);
    return raw === undefined ? [] : parseAddressList(raw);
  }))];
  const hasWallets = addresses.length > 0 || values.has('--wallets-file');
  if (hasWallets && values.has('--top')) throw new Error('--top cannot be combined with wallet options');

  const integer = (flag: string, fallback: number, max: number): number => {
    const raw = values.get(flag);
    if (raw === undefined) return fallback;
    const n = Number(raw);
    if (!/^\d+$/.test(raw) || !Number.isSafeInteger(n) || n < 1 || n > max) {
      throw new Error(flag + ' must be an integer between 1 and ' + max);
    }
    return n;
  };
  const minUsd = values.has('--min-usd') ? Number(values.get('--min-usd')) : 0;
  if (!Number.isFinite(minUsd) || minUsd < 0) throw new Error('--min-usd must be a non-negative number');
  const side = values.get('--side');
  if (side !== undefined && side !== 'buy' && side !== 'sell') throw new Error('--side must be buy or sell');
  const sort = values.get('--sort') ?? (mode === 'open' ? 'size' : 'recent');
  if (sort !== 'size' && sort !== 'recent' && sort !== 'distance') throw new Error('--sort must be one of: size, recent, distance');
  const allDexes = flags.has('--all-dexes');
  if (allDexes && values.has('--dexes')) throw new Error('Use either --dexes or --all-dexes');
  const statuses = list(values.get('--status'), '--status');
  if (mode === 'open' && statuses.length) throw new Error('--status requires --mode history or --mode twap');
  const snapshot = values.get('--snapshot');
  const update = flags.has('--update');
  if (snapshot && mode !== 'open') throw new Error('--snapshot is only available for open orders');
  if (update && !snapshot) throw new Error('--update requires --snapshot');
  const out = values.get('--out');
  const format = values.get('--format');
  if (format !== undefined && format !== 'jsonl' && format !== 'csv') throw new Error('--format must be one of: jsonl, csv');
  if (format && !out) throw new Error('--format requires --out');
  const exportData = values.get('--export') ?? 'orders';
  if (exportData !== 'orders' && exportData !== 'changes') throw new Error('--export must be one of: orders, changes');
  if (exportData === 'changes' && (!out || !snapshot)) throw new Error('--export changes requires --out and an existing --snapshot');
  const walletsFile = values.get('--wallets-file');

  return {
    command: 'orders', testnet: flags.has('--testnet'), json: flags.has('--json'), mode, addresses,
    ...(walletsFile ? { walletsFile } : {}),
    top: integer('--top', 10, 50),
    dexes: [...new Set(list(values.get('--dexes'), '--dexes').map((d) => d.toLowerCase()))],
    allDexes,
    selectionProvided: hasWallets || values.has('--top') || values.has('--dexes') || allDexes,
    coins: list(values.get('--coins'), '--coins').map((c) => c.toLowerCase()),
    statuses, 
    ...(side ? { side } : {}),
    minUsd, sort, limit: integer('--limit', 25, 100_000),
    ...(snapshot ? { snapshot } : {}),
    update,
    ...(out ? { out } : {}),
    ...(format ? { format } : {}),
    exportData,
  };
}
