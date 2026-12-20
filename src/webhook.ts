export interface WebhookEventPayload {
  source: 'hyperliquid-whale-tracker';
  network: 'mainnet' | 'testnet';
  kind: 'whale_trade' | 'whale_fill';
  timestamp: string;
  summary: string;
  data: Record<string, unknown>;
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

export async function dispatchWebhook(
  url: string,
  payload: WebhookEventPayload,
  live: boolean,
): Promise<{ sent: boolean; status?: number }> {
  if (!live) {
    return { sent: false };
  }
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      content: payload.summary,
      text: payload.summary,
      ...payload,
    }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) {
    throw new Error('Webhook POST failed with HTTP ' + response.status);
  }
  return { sent: true, status: response.status };
}
