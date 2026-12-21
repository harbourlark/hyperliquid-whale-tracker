import type { ExportFormat } from './export.js';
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

export interface HelpOptions {
  command: 'help';
}

export type CliOptions =
  | TradesOptions
  | LeaderboardOptions
  | WalletOptions
  | LiquidationsOptions
  | WatchOptions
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
    '  watch         Stream live userFills for one or more public 0x whale wallets',
    '',
    'Common options:',
    '  --testnet          Use Hyperliquid testnet endpoints instead of mainnet',
    '  --json             Emit structured JSON (or NDJSON for streaming commands)',
    '  --wallets-file     Load labelled 0x wallet addresses from a text or JSON file (watch, liquidations)',
    '  --wallets          Comma-separated 0x wallet addresses (alias for --addresses)',
    '  --webhook <url>    POST JSON alerts for fills/trades above --min-usd (requires --live to send)',
    '  --webhook-dry-run  Format and print webhook alert payloads without sending HTTP requests',
    '  --out <path>       Append fills, trades, or position snapshots to a JSONL or CSV file',
    '  --format <fmt>     Export format for --out: jsonl or csv (inferred from extension by default)',
    '  --help             Show this help message',
    '',
    'Examples:',
    '  hl-whale trades --coins BTC,ETH,SOL,HYPE --min-usd 50000 --out ./trades.jsonl --duration 15',
    '  hl-whale leaderboard --window month --sort account-value --limit 15',
    '  hl-whale wallet --address 0x... --fills 10',
    '  hl-whale liquidations --wallets-file ./whales.txt --out ./risks.csv --format csv',
    '  hl-whale watch --wallets-file ./whales.txt --min-usd 10000 --webhook-dry-run --out ./fills.jsonl',
  ].join('\n');
}
