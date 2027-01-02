import type { ExportFormat } from './export.js';
import { parseOrdersArgs, type OrdersOptions } from './order-options.js';
import { parseLedgerArgs, type LedgerOptions } from './ledger-options.js';
import type { LeaderboardSort, LeaderboardWindow } from './leaderboard.js';

export interface BaseOptions {
  testnet: boolean;
  json: boolean;
}

export interface TradesOptions extends BaseOptions {
  command: 'trades';
  coins: string[];
  minUsd: number;
  durationSec?: number;
  webhook?: string;
  webhookDryRun: boolean;
  live: boolean;
  out?: string;
  format?: ExportFormat;
}

export interface LeaderboardOptions extends BaseOptions {
  command: 'leaderboard';
  window: LeaderboardWindow;
  sort: LeaderboardSort;
  minAccountValue: number;
  limit: number;
}

export interface WalletOptions extends BaseOptions {
  command: 'wallet';
  address?: string;
  fills: number;
}

export interface LiquidationsOptions extends BaseOptions {
  command: 'liquidations';
  addresses?: string[];
  walletsFile?: string;
  top: number;
  window: LeaderboardWindow;
  sort: LeaderboardSort;
  minAccountValue: number;
  minNotional: number;
  maxDistPct: number;
  limit: number;
  out?: string;
  format?: ExportFormat;
}

export interface WatchOptions extends BaseOptions {
  command: 'watch';
  addresses?: string[];
  walletsFile?: string;
  top?: number;
  minUsd: number;
  includeSnapshot: boolean;
  durationSec?: number;
  webhook?: string;
  webhookDryRun: boolean;
  live: boolean;
  out?: string;
  format?: ExportFormat;
}

export interface ExposureOptions extends BaseOptions {
  command: 'exposure';
  addresses?: string[];
  walletsFile?: string;
  top: number;
  window: LeaderboardWindow;
  sortWallets: LeaderboardSort;
  minAccountValue: number;
  dexes: string[];
  allDexes: boolean;
  selectionProvided: boolean;
  coins: string[];
  minUsd: number;
  limit: number;
  snapshot?: string;
  update: boolean;
  out?: string;
  format?: ExportFormat;
  exportData: 'positions' | 'changes';
}

export interface FundingOptions extends BaseOptions {
  command: 'funding';
  wallets?: string;
  walletsFile?: string;
  days: number;
  coins: string[];
  details: boolean;
  out?: string;
  format?: ExportFormat;
}

export interface HelpOptions {
  command: 'help';
}

export type CliOptions =
  | TradesOptions
  | LeaderboardOptions
  | WalletOptions
  | LiquidationsOptions
  | WatchOptions
  | ExposureOptions
  | FundingOptions
  | OrdersOptions
  | LedgerOptions
  | HelpOptions;

const VALID_WINDOWS = new Set<LeaderboardWindow>(['day', 'week', 'month', 'allTime']);
const VALID_SORTS = new Set<LeaderboardSort>(['account-value', 'pnl', 'roi', 'volume']);
const VALID_FORMATS = new Set<ExportFormat>(['jsonl', 'csv']);

function parsePositiveNumber(value: string, flag: string): number {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) {
    throw new Error(flag + ' must be a positive number');
  }
  return n;
}

function parseNonNegativeNumber(value: string, flag: string): number {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) {
    throw new Error(flag + ' must be a non-negative number');
  }
  return n;
}

function parsePositiveInt(value: string, flag: string): number {
  const n = Number(value);
  if (!Number.isInteger(n) || n <= 0) {
    throw new Error(flag + ' must be a positive integer');
  }
  return n;
}

function parseFormat(value: string | undefined): ExportFormat | undefined {
  if (value === undefined) {
    return undefined;
  }
  const lowered = value.trim().toLowerCase() as ExportFormat;
  if (!VALID_FORMATS.has(lowered)) {
    throw new Error('--format must be one of: jsonl, csv');
  }
  return lowered;
}

function readFlagValue(argv: string[], idx: number, flag: string): string {
  const next = argv[idx + 1];
  if (!next || next.startsWith('--')) {
    throw new Error('Missing value for ' + flag);
  }
  return next;
}

export function parseArgs(argv: string[]): CliOptions {
  if (argv.length === 0 || argv[0] === '--help' || argv[0] === '-h' || argv[0] === 'help') {
    return { command: 'help' };
  }

  const command = argv[0];
  const rest = argv.slice(1);
  if (rest.includes('--help') || rest.includes('-h')) {
    return { command: 'help' };
  }

  if (command === 'orders') return parseOrdersArgs(rest);
  if (command === 'ledger') return parseLedgerArgs(rest);

  let testnet = false;
  let json = false;
  let live = false;
  let webhookDryRun = false;
  let includeSnapshot = false;
  const values = new Map<string, string>();

  for (let i = 0; i < rest.length; i += 1) {
    const token = rest[i] ?? '';
    if (token === '--testnet') {
      testnet = true;
    } else if (token === '--json') {
      json = true;
    } else if (token === '--live') {
      live = true;
    } else if (token === '--webhook-dry-run') {
      webhookDryRun = true;
    } else if (command === 'funding' && token === '--details') {
      values.set(token, 'true');
    } else if (command === 'exposure' && (token === '--update' || token === '--all-dexes')) {
      values.set(token, 'true');
    } else if (token === '--include-snapshot') {
      includeSnapshot = true;
    } else if (token.startsWith('--')) {
      const val = readFlagValue(rest, i, token);
      values.set(token, val);
      i += 1;
    } else {
      throw new Error('Unexpected positional argument: ' + token);
    }
  }

  switch (command) {
    case 'trades': {
      const coinsRaw = values.get('--coins') ?? 'BTC,ETH,SOL,HYPE';
      const coins = coinsRaw
        .split(',')
        .map((c) => c.trim().toUpperCase())
        .filter((c) => c.length > 0);
      if (coins.length === 0) {
        throw new Error('--coins must include at least one symbol');
      }
      const minUsd = values.has('--min-usd')
        ? parseNonNegativeNumber(values.get('--min-usd') ?? '', '--min-usd')
        : 50_000;
      const durationSec = values.has('--duration')
        ? parsePositiveInt(values.get('--duration') ?? '', '--duration')
        : undefined;
      const webhook = values.get('--webhook');
      const out = values.get('--out');
      const format = parseFormat(values.get('--format'));
      return {
        command: 'trades',
        testnet,
        json,
        coins,
        minUsd,
        ...(durationSec !== undefined ? { durationSec } : {}),
        ...(webhook !== undefined ? { webhook } : {}),
        webhookDryRun,
        live,
        ...(out !== undefined ? { out } : {}),
        ...(format !== undefined ? { format } : {}),
      };
    }

    case 'leaderboard': {
      const windowRaw = (values.get('--window') ?? 'month') as LeaderboardWindow;
      if (!VALID_WINDOWS.has(windowRaw)) {
        throw new Error('--window must be one of: day, week, month, allTime');
      }
      const sortRaw = (values.get('--sort') ?? 'pnl') as LeaderboardSort;
      if (!VALID_SORTS.has(sortRaw)) {
        throw new Error('--sort must be one of: account-value, pnl, roi, volume');
      }
      const minAccountValue = values.has('--min-account-value')
        ? parseNonNegativeNumber(values.get('--min-account-value') ?? '', '--min-account-value')
        : 100_000;
      const limit = values.has('--limit')
        ? parsePositiveInt(values.get('--limit') ?? '', '--limit')
        : 20;
      return {
        command: 'leaderboard',
        testnet,
        json,
        window: windowRaw,
        sort: sortRaw,
        minAccountValue,
        limit,
      };
    }

    case 'wallet': {
      const address = values.get('--address');
      const fills = values.has('--fills')
        ? parsePositiveInt(values.get('--fills') ?? '', '--fills')
        : 10;
      return {
        command: 'wallet',
        testnet,
        json,
        ...(address !== undefined ? { address } : {}),
        fills,
      };
    }

    case 'funding': {
      const allowed = new Set(['--wallets', '--addresses', '--address', '--wallets-file', '--days', '--coins', '--details', '--out', '--format']);
      for (const flag of values.keys()) {
        if (!allowed.has(flag)) throw new Error('Unknown option for funding: ' + flag);
      }
      if (live || webhookDryRun || includeSnapshot) {
        throw new Error('The funding command is read-only and does not support --live, --webhook-dry-run or --include-snapshot');
      }
      const walletFlags = ['--wallets', '--addresses', '--address'].filter((f) => values.has(f));
      const addresses = walletFlags.flatMap((f) => {
        const raw = values.get(f) ?? '';
        const list = raw.split(',').map((a) => a.trim()).filter(Boolean);
        if (!list.length) throw new Error(f + ' must include at least one wallet address');
        return list;
      });
      const days = values.has('--days') ? parsePositiveInt(values.get('--days') ?? '', '--days') : 7;
      if (days > 90) throw new Error('--days must be at most 90');
      const coins = values.has('--coins')
        ? [...new Set((values.get('--coins') ?? '').split(',').map((c) => {
            const item = c.trim();
            const colon = item.indexOf(':');
            return colon >= 0 ? item.slice(0, colon).toLowerCase() + ':' + item.slice(colon + 1).toUpperCase() : item.toUpperCase();
          }).filter(Boolean))]
        : [];
      if (values.has('--coins') && coins.length === 0) throw new Error('--coins must include at least one symbol');
      const walletsFile = values.get('--wallets-file');
      const out = values.get('--out');
      const format = parseFormat(values.get('--format'));
      if (format && !out) throw new Error('--format requires --out');
      return {
        command: 'funding',
        testnet,
        json,
        ...(addresses.length ? { wallets: addresses.join(',') } : {}),
        ...(walletsFile !== undefined ? { walletsFile } : {}),
        days,
        coins,
        details: values.has('--details'),
        ...(out !== undefined ? { out } : {}),
        ...(format !== undefined ? { format } : {}),
      };
    }

    case 'liquidations': {
      const addressesRaw =
        values.get('--wallets') ?? values.get('--addresses') ?? values.get('--address');
      const addresses = addressesRaw
        ? addressesRaw
            .split(',')
            .map((a) => a.trim())
            .filter((a) => a.length > 0)
        : undefined;
      const walletsFile = values.get('--wallets-file');
      const top = values.has('--top') ? parsePositiveInt(values.get('--top') ?? '', '--top') : 25;
      const windowRaw = (values.get('--window') ?? 'day') as LeaderboardWindow;
      if (!VALID_WINDOWS.has(windowRaw)) {
        throw new Error('--window must be one of: day, week, month, allTime');
      }
      const sortRaw = (values.get('--sort') ?? 'roi') as LeaderboardSort;
      if (!VALID_SORTS.has(sortRaw)) {
        throw new Error('--sort must be one of: account-value, pnl, roi, volume');
      }
      const minAccountValue = values.has('--min-account-value')
        ? parseNonNegativeNumber(values.get('--min-account-value') ?? '', '--min-account-value')
        : 50_000;
      const minNotional = values.has('--min-notional')
        ? parseNonNegativeNumber(values.get('--min-notional') ?? '', '--min-notional')
        : 10_000;
      const maxDistPct = values.has('--max-dist-pct')
        ? parsePositiveNumber(values.get('--max-dist-pct') ?? '', '--max-dist-pct')
        : 25;
      const limit = values.has('--limit')
        ? parsePositiveInt(values.get('--limit') ?? '', '--limit')
        : 25;
      const out = values.get('--out');
      const format = parseFormat(values.get('--format'));
      return {
        command: 'liquidations',
        testnet,
        json,
        ...(addresses !== undefined ? { addresses } : {}),
        ...(walletsFile !== undefined ? { walletsFile } : {}),
        top,
        window: windowRaw,
        sort: sortRaw,
        minAccountValue,
        minNotional,
        maxDistPct,
        limit,
        ...(out !== undefined ? { out } : {}),
        ...(format !== undefined ? { format } : {}),
      };
    }

    case 'watch': {
      const addressesRaw =
        values.get('--wallets') ?? values.get('--addresses') ?? values.get('--address');
      const addresses = addressesRaw
        ? addressesRaw
            .split(',')
            .map((a) => a.trim())
            .filter((a) => a.length > 0)
        : undefined;
      const walletsFile = values.get('--wallets-file');
      const top = values.has('--top') ? parsePositiveInt(values.get('--top') ?? '', '--top') : undefined;
      const minUsd = values.has('--min-usd')
        ? parseNonNegativeNumber(values.get('--min-usd') ?? '', '--min-usd')
        : 10_000;
      const durationSec = values.has('--duration')
        ? parsePositiveInt(values.get('--duration') ?? '', '--duration')
        : undefined;
      const webhook = values.get('--webhook');
      const out = values.get('--out');
      const format = parseFormat(values.get('--format'));
      return {
        command: 'watch',
        testnet,
        json,
        ...(addresses !== undefined ? { addresses } : {}),
        ...(walletsFile !== undefined ? { walletsFile } : {}),
        ...(top !== undefined ? { top } : {}),
        minUsd,
        includeSnapshot,
        ...(durationSec !== undefined ? { durationSec } : {}),
        ...(webhook !== undefined ? { webhook } : {}),
        webhookDryRun,
        live,
        ...(out !== undefined ? { out } : {}),
        ...(format !== undefined ? { format } : {}),
      };
    }

    case 'exposure': {
      const allowed = new Set([
        '--wallets', '--addresses', '--address', '--wallets-file', '--top', '--window', '--sort',
        '--min-account-value', '--dexes', '--all-dexes', '--coins', '--min-usd', '--limit',
        '--snapshot', '--update', '--out', '--format', '--export',
      ]);
      for (const flag of values.keys()) {
        if (!allowed.has(flag)) throw new Error('Unknown option for exposure: ' + flag);
      }
      if (live || webhookDryRun || includeSnapshot) {
        throw new Error('The exposure command is read-only and does not support --live, --webhook-dry-run or --include-snapshot');
      }
      const walletFlags = ['--wallets', '--addresses', '--address'].filter((f) => values.has(f));
      const addresses = walletFlags.flatMap((f) => {
        const raw = values.get(f) ?? '';
        const list = raw.split(',').map((a) => a.trim()).filter(Boolean);
        if (!list.length) throw new Error(f + ' must include at least one wallet address');
        return list;
      });
      const walletsFile = values.get('--wallets-file');
      const windowRaw = (values.get('--window') ?? 'month') as LeaderboardWindow;
      if (!VALID_WINDOWS.has(windowRaw)) throw new Error('--window must be one of: day, week, month, allTime');
      const sortRaw = (values.get('--sort') ?? 'volume') as LeaderboardSort;
      if (!VALID_SORTS.has(sortRaw)) throw new Error('--sort must be one of: account-value, pnl, roi, volume');
      const list = (flag: string): string[] => {
        if (!values.has(flag)) return [];
        const items = (values.get(flag) ?? '').split(',').map((s) => s.trim()).filter(Boolean);
        if (!items.length) throw new Error(flag + ' must include at least one value');
        return [...new Set(items)];
      };
      const dexes = list('--dexes');
      const allDexes = values.has('--all-dexes');
      if (allDexes && dexes.length) throw new Error('Use either --dexes or --all-dexes, not both');
      const exportData = values.get('--export') ?? 'positions';
      if (exportData !== 'positions' && exportData !== 'changes') {
        throw new Error('--export must be one of: positions, changes');
      }
      const snapshot = values.get('--snapshot');
      const out = values.get('--out');
      const format = parseFormat(values.get('--format'));
      const selectionProvided = [...values.keys()].some((f) =>
        ['--wallets', '--addresses', '--address', '--wallets-file', '--top', '--window', '--sort',
          '--min-account-value', '--dexes', '--all-dexes'].includes(f));
      return {
        command: 'exposure',
        testnet,
        json,
        ...(walletFlags.length ? { addresses } : {}),
        ...(walletsFile !== undefined ? { walletsFile } : {}),
        top: values.has('--top') ? parsePositiveInt(values.get('--top') ?? '', '--top') : 10,
        window: windowRaw,
        sortWallets: sortRaw,
        minAccountValue: values.has('--min-account-value')
          ? parseNonNegativeNumber(values.get('--min-account-value') ?? '', '--min-account-value')
          : 100_000,
        dexes,
        allDexes,
        selectionProvided,
        coins: list('--coins'),
        minUsd: values.has('--min-usd') ? parseNonNegativeNumber(values.get('--min-usd') ?? '', '--min-usd') : 0,
        limit: values.has('--limit') ? parsePositiveInt(values.get('--limit') ?? '', '--limit') : 25,
        ...(snapshot !== undefined ? { snapshot } : {}),
        update: values.has('--update'),
        ...(out !== undefined ? { out } : {}),
        ...(format !== undefined ? { format } : {}),
        exportData,
      };
    }

    default:
      throw new Error(
        'Unknown command: ' + command + '. Run "hl-whale --help" to list available commands.',
      );
  }
}

export function helpText(): string {
  return [
    'hl-whale: Hyperliquid whale, leaderboard, and liquidation-risk tracker CLI',
    '',
    'Usage:',
    '  hl-whale <command> [options]',
    '',
    'Commands:',
    '  trades        Stream live whale trades over Hyperliquid WebSockets',
    '  leaderboard   Rank top Hyperliquid leaderboard whales by equity, PnL, ROI, or volume',
    '  wallet        Inspect a public 0x wallet: positions, liquidation distance, orders, fills',
    '  liquidations  Scan whale wallets and rank open positions closest to liquidation',
    '  funding       Summarise funding payments received and paid by public wallets',
    '  exposure      Aggregate whale long and short exposure, and compare saved position snapshots',
    '  orders        Inspect open orders, order history and TWAP history across wallets; compare order snapshots',
    '  ledger        Read wallet deposits, withdrawals, transfers and vault movements; group by counterparty',
    '  watch         Stream live userFills for one or more public 0x whale wallets',
    '',
    'Common options:',
    '  --testnet          Use Hyperliquid testnet endpoints instead of mainnet',
    '  --json             Emit structured JSON (or NDJSON for streaming commands)',
    '  --wallets-file     Load labelled 0x wallet addresses from a text or JSON file (watch, liquidations, exposure, funding, orders, ledger)',
    '  --wallets          Comma-separated 0x wallet addresses (alias for --addresses)',
    '  --webhook <url>    POST JSON alerts for fills/trades above --min-usd (requires --live to send)',
    '  --webhook-dry-run  Format and print webhook alert payloads without sending HTTP requests',
    '  --out <path>       Append fills, trades, or position snapshots to a JSONL or CSV file',
    '  --format <fmt>     Export format for --out: jsonl or csv (inferred from extension by default)',
    '  --help             Show this help message',
    '',
    'Exposure options:',
    '  --snapshot <path>  Save the first snapshot, then compare with it on later runs',
    '  --update           Replace the existing snapshot after a complete comparison',
    '  --dexes <names>    Read only these HIP-3 perpetual DEXs (comma-separated)',
    '  --all-dexes        Read the default perpetual DEX and all HIP-3 DEXs',
    '  --export <data>    Data written to --out: positions (default) or changes',
    '',
    'Funding options:',
    '  --days <n>         Number of days to read, from 1 to 90 (default: 7)',
    '  --coins <names>    Filter markets, for example BTC,ETH,xyz:TSLA',
    '  --details          Include individual payments in JSON and export them with --out',
    '',
    'Orders options:',
    '  --mode <mode>      open (default), history or twap',
    '  --dexes <names>    default and/or HIP-3 DEX names; --all-dexes reads every perpetual DEX',
    '  --top <n>          Read the top leaderboard wallets by account value (default: 10)',
    '  --coins <names>    Filter markets; --side buy|sell filters direction',
    '  --status <list>    Filter history or TWAP statuses, for example filled,canceled',
    '  --min-usd <n>      Minimum remaining notional; --limit <n> limits displayed rows (default: 25)',
    '  --sort <order>     size, recent or distance from the current mid price',
    '  --snapshot <path>  Save or compare open orders; --update replaces the snapshot',
    '  --export <data>    Data written to --out: orders (default) or changes',
    '',
    'Ledger options:',
    '  --days <n>         Number of days to read, from 1 to 365 (default: 7)',
    '  --types <list>     Filter entry types, for example deposit,withdraw,spotTransfer,vaultDeposit',
    '  --tokens <list>    Filter tokens, for example USDC,HYPE',
    '  --direction <dir>  in, out, internal or other',
    '  --counterparty <0x> Filter by counterparty or vault address',
    '  --min-usd <n>      Minimum USD value; --limit <n> limits displayed entries and counterparties',
    '  --export <data>    Data written to --out: entries (default), summary or counterparties',
    '',
    'Examples:',
    '  hl-whale orders --wallets-file ./whales.txt --all-dexes --snapshot ./orders.json',
    '  hl-whale trades --coins BTC,ETH,SOL,HYPE --min-usd 50000 --out ./trades.jsonl --duration 15',
    '  hl-whale leaderboard --window month --sort account-value --limit 15',
    '  hl-whale funding --wallets-file ./whales.txt --days 7 --out ./funding.csv',
    '  hl-whale wallet --address 0x... --fills 10',
    '  hl-whale liquidations --wallets-file ./whales.txt --out ./risks.csv --format csv',
    '  hl-whale exposure --top 10 --snapshot ./whales.json',
    '  hl-whale watch --wallets-file ./whales.txt --min-usd 10000 --webhook-dry-run --out ./fills.jsonl',
  ].join('\n');
}
