import { existsSync } from 'node:fs';
import { loadEnvFile } from 'node:process';
import { RestClient, WebsocketClient } from '@siebly/hyperliquid-api';

export function loadDotEnv(): void {
  if (existsSync('.env')) {
    try {
      loadEnvFile('.env');
    } catch {
      // Explicit environment variables still apply when .env cannot be read.
    }
  }
}

export function createRestClient(testnet: boolean): RestClient {
  return new RestClient({ testnet });
}

const quietLogger = {
  trace: () => undefined,
  debug: () => undefined,
  info: () => undefined,
  warning: () => undefined,
  error: (...params: unknown[]) => {
    console.error(...params);
  },
};

/** WebSocket client with a 10 second connection timeout for reliable connections on slower links. */
export function createWebsocketClient(testnet: boolean): WebsocketClient {
  return new WebsocketClient({ testnet, connectionTimeout: 10_000 }, quietLogger);
}

export function normaliseAddress(value: string | undefined, label = 'Address'): string {
  const address = value?.trim();
  if (!address) {
    throw new Error(label + ' is required. Pass --address 0x... or set HYPERLIQUID_WHALE_ADDRESS.');
  }
  if (!/^0x[0-9a-fA-F]{40}$/.test(address)) {
    throw new Error(label + ' must be a 42 character hex address starting with 0x');
  }
  return address.toLowerCase();
}

export function parseAddressList(raw: string): string[] {
  const parts = raw
    .split(',')
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
  if (parts.length === 0) {
    throw new Error('At least one 0x wallet address is required.');
  }
  const unique = new Set<string>();
  for (const part of parts) {
    unique.add(normaliseAddress(part, 'Wallet address'));
  }
  return [...unique];
}

export function networkLabel(testnet: boolean): 'mainnet' | 'testnet' {
  return testnet ? 'testnet' : 'mainnet';
}
