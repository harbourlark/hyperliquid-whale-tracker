export interface WebhookEventPayload {
  source: 'hyperliquid-whale-tracker';
  network: 'mainnet' | 'testnet';
  kind: 'whale_trade' | 'whale_fill';
  timestamp: string;
  summary: string;
  data: Record<string, unknown>;
}

export interface WebhookDispatchOptions {
  live: boolean;
  dryRun?: boolean;
  maxRetries?: number;
  timeoutMs?: number;
  retryDelayMs?: number;
  fetchFn?: typeof fetch;
  onDryRun?: (body: string, url?: string) => void;
}

export interface WebhookDispatchResult {
  sent: boolean;
  dryRun: boolean;
  status?: number;
  attempts: number;
  body: string;
}

export function validateWebhookUrl(raw: string): string {
  const trimmed = raw.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('Invalid --webhook URL: ' + trimmed);
  }
  const isHttps = parsed.protocol === 'https:';
  const isLocalHttp =
    parsed.protocol === 'http:' &&
    (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1');
  if (!isHttps && !isLocalHttp) {
    throw new Error('Webhook URL must use https:// (or http://localhost for local development)');
  }
  return parsed.toString();
}

export function formatWebhookBody(payload: WebhookEventPayload): string {
  return JSON.stringify({
    content: payload.summary,
    text: payload.summary,
    ...payload,
  });
}

export function shouldAlertForNotional(notionalUsd: number, minUsd: number): boolean {
  return Number.isFinite(notionalUsd) && Number.isFinite(minUsd) && notionalUsd >= minUsd;
}

function isRetryableStatus(status: number): boolean {
  return status === 429 || status >= 500;
}

function sleep(ms: number): Promise<void> {
  if (ms <= 0) {
    return Promise.resolve();
  }
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function dispatchWebhook(
  url: string | undefined,
  payload: WebhookEventPayload,
  liveOrOptions: boolean | WebhookDispatchOptions,
): Promise<WebhookDispatchResult> {
  const opts: WebhookDispatchOptions =
    typeof liveOrOptions === 'boolean' ? { live: liveOrOptions } : liveOrOptions;
  const body = formatWebhookBody(payload);
  const isDryRun = opts.dryRun === true || !opts.live || !url;

  if (isDryRun) {
    if (opts.onDryRun) {
      opts.onDryRun(body, url);
    }
    return { sent: false, dryRun: true, attempts: 0, body };
  }

  const maxRetries = opts.maxRetries ?? 2;
  const timeoutMs = opts.timeoutMs ?? 10_000;
  const retryDelayMs = opts.retryDelayMs ?? 500;
  const fetchFn = opts.fetchFn ?? fetch;

  let lastError: Error | undefined;
  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    try {
      const response = await fetchFn(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body,
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (response.ok) {
        return {
          sent: true,
          dryRun: false,
          status: response.status,
          attempts: attempt + 1,
          body,
        };
      }
      lastError = new Error('Webhook POST failed with HTTP ' + response.status);
      if (!isRetryableStatus(response.status) || attempt === maxRetries) {
        throw lastError;
      }
    } catch (err: unknown) {
      lastError = err instanceof Error ? err : new Error(String(err));
      if (lastError.message.startsWith('Webhook POST failed with HTTP ')) {
        const status = Number(lastError.message.slice('Webhook POST failed with HTTP '.length));
        if (Number.isFinite(status) && !isRetryableStatus(status)) {
          throw lastError;
        }
      }
      if (attempt === maxRetries) {
        throw lastError;
      }
    }
    await sleep(retryDelayMs * 2 ** attempt);
  }

  throw lastError ?? new Error('Webhook POST failed');
}
