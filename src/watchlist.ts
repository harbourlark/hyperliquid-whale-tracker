import { readFileSync } from 'node:fs';
import { normaliseAddress } from './client.js';

export interface WatchlistEntry {
  address: string;
  label: string | null;
}

function cleanLabel(raw: unknown): string | null {
  if (typeof raw !== 'string') {
    return null;
  }
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function parseJsonWatchlist(trimmed: string, sourceName: string): WatchlistEntry[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    throw new Error('Invalid JSON in ' + sourceName + ': ' + message);
  }

  let items: unknown[];
  if (Array.isArray(parsed)) {
    items = parsed;
  } else if (parsed && typeof parsed === 'object') {
    const obj = parsed as Record<string, unknown>;
    if (Array.isArray(obj.wallets)) {
      items = obj.wallets;
    } else if (Array.isArray(obj.addresses)) {
      items = obj.addresses;
    } else {
      throw new Error(sourceName + ' JSON object must contain a "wallets" or "addresses" array.');
    }
  } else {
    throw new Error(sourceName + ' JSON must be an array of wallet addresses or objects.');
  }

  const rawEntries: WatchlistEntry[] = [];
  for (let i = 0; i < items.length; i += 1) {
    const item = items[i];
    if (typeof item === 'string') {
      rawEntries.push({
        address: normaliseAddress(item, sourceName + ' entry #' + (i + 1)),
        label: null,
      });
    } else if (item && typeof item === 'object') {
      const rec = item as Record<string, unknown>;
      const rawAddress =
        typeof rec.address === 'string'
          ? rec.address
          : typeof rec.wallet === 'string'
            ? rec.wallet
            : undefined;
      const address = normaliseAddress(rawAddress, sourceName + ' entry #' + (i + 1));
      const label = cleanLabel(rec.label ?? rec.name);
      rawEntries.push({ address, label });
    } else {
      throw new Error(sourceName + ' entry #' + (i + 1) + ' must be an address string or object.');
    }
  }

  return mergeWatchlists(rawEntries);
}

function parseTextWatchlist(content: string, sourceName: string): WatchlistEntry[] {
  const lines = content.split(/\r?\n/);
  const rawEntries: WatchlistEntry[] = [];

  for (let i = 0; i < lines.length; i += 1) {
    const rawLine = (lines[i] ?? '').trim();
    if (!rawLine || rawLine.startsWith('#')) {
      continue;
    }

    let addressPart = rawLine;
    let label: string | null = null;

    const hashIdx = rawLine.indexOf('#');
    if (hashIdx >= 0) {
      addressPart = rawLine.slice(0, hashIdx).trim();
      label = cleanLabel(rawLine.slice(hashIdx + 1));
    }

    if (!addressPart) {
      continue;
    }

    // Support optional "0x...,Label" or "0x... Label" when no inline # label is present.
    if (label === null) {
      const commaIdx = addressPart.indexOf(',');
      if (commaIdx >= 0) {
        label = cleanLabel(addressPart.slice(commaIdx + 1));
        addressPart = addressPart.slice(0, commaIdx).trim();
      } else {
        const wsMatch = addressPart.match(/^(\S+)\s+(.+)$/);
        if (wsMatch) {
          addressPart = wsMatch[1] ?? addressPart;
          label = cleanLabel(wsMatch[2]);
        }
      }
    }

    const address = normaliseAddress(addressPart, sourceName + ' line ' + (i + 1));
    rawEntries.push({ address, label });
  }

  return mergeWatchlists(rawEntries);
}

export function parseWatchlistContent(content: string, sourceName = 'watchlist'): WatchlistEntry[] {
  const trimmed = content.trim();
  if (!trimmed) {
    throw new Error('Watchlist ' + sourceName + ' is empty.');
  }

  const entries =
    trimmed.startsWith('[') || trimmed.startsWith('{')
      ? parseJsonWatchlist(trimmed, sourceName)
      : parseTextWatchlist(content, sourceName);

  if (entries.length === 0) {
    throw new Error('Watchlist ' + sourceName + ' contains no wallet addresses.');
  }

  return entries;
}

export function loadWatchlistFile(filePath: string): WatchlistEntry[] {
  const content = readFileSync(filePath, 'utf8');
  return parseWatchlistContent(content, filePath);
}

export function mergeWatchlists(...lists: WatchlistEntry[][]): WatchlistEntry[] {
  const byAddress = new Map<string, WatchlistEntry>();
  for (const list of lists) {
    for (const entry of list) {
      const address = normaliseAddress(entry.address, 'Wallet address');
      const label = cleanLabel(entry.label);
      const existing = byAddress.get(address);
      if (!existing) {
        byAddress.set(address, { address, label });
      } else if (existing.label === null && label !== null) {
        existing.label = label;
      }
    }
  }
  return [...byAddress.values()];
}
