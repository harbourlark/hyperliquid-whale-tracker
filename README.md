# Hyperliquid Whale Tracker CLI

Track Hyperliquid whale trades, top leaderboard wallets, public wallet positions, liquidation risk, and live wallet fills from the terminal in TypeScript. Built on [`@siebly/hyperliquid-api`](https://www.npmjs.com/package/@siebly/hyperliquid-api), the leading community maintained open-source SDK for the Hyperliquid REST and WebSocket APIs.

![Hyperliquid Whale Tracker Demo](https://raw.githubusercontent.com/harbourlark/hyperliquid-whale-tracker/main/assets/demo.gif)

No API key or private key is required. Every command reads live public on-chain data from Hyperliquid mainnet or testnet (`--testnet`).

## Commands

| Command | Purpose | Transport |
| --- | --- | --- |
| `trades` | Stream large perpetual trades across coins above a USD notional threshold | WebSocket (`trades`) |
| `leaderboard` | Rank top Hyperliquid leaderboard wallets by PnL, ROI, volume, or account value | Public stats JSON |
| `wallet` | Inspect a public `0x...` wallet: equity, margin ratio, positions, liquidation distances, open orders, and recent fills | REST (`getPerpAccountSummary`, `getAllMids`, `getOpenOrders`, `getUserFills`) |
| `liquidations` | Scan top leaderboard or custom whale wallets and rank open positions closest to liquidation | REST (`getAllMids`, `getPerpAccountSummary`) |
| `watch` | Stream live `userFills` for one or more public `0x...` whale wallets | WebSocket (`userFills`) |

Every command supports `--testnet` and `--json` (or NDJSON for streaming commands). Optional webhook alerts on `trades` and `watch` run in dry-run mode by default and only send HTTP POST requests when `--live` is passed.

## Quick start

Requires Node.js 20 or newer.

```bash
git clone https://github.com/harbourlark/hyperliquid-whale-tracker.git
cd hyperliquid-whale-tracker
npm install
npm run build
```

Run any command immediately with no configuration:

```bash
# Rank top Hyperliquid leaderboard whales by monthly PnL
node dist/cli.js leaderboard --window month --sort pnl --limit 10

# Scan leveraged whale positions closest to liquidation
node dist/cli.js liquidations --top 25 --max-dist-pct 25 --min-notional 10000

# Inspect a public 0x whale wallet
node dist/cli.js wallet --address 0xd5e651072b526b8928cc83b4641575b8c3a42e27 --fills 5

# Stream live whale trades over $50,000 on BTC, ETH, SOL, and HYPE
node dist/cli.js trades --coins BTC,ETH,SOL,HYPE --min-usd 50000

# Watch live fills from the top 5 whales by 24h volume
node dist/cli.js watch --top 5 --min-usd 10000
```

## Example output

### Liquidation-risk radar (`liquidations`)

```text
$ node dist/cli.js liquidations --limit 8
Hyperliquid whale liquidation radar (mainnet, scanned 25 wallets, 29 open positions)
Filters: distance to liquidation <= 25%  |  notional >= $10.0K  |  matched notional at risk: $8.28M

Wallet                    Coin  Side   Notional       Mark     Liq px  Dist to liq    uPnL  Lev
------------------------  ----  -----  --------  ---------  ---------  -----------  ------  ---
0xd5e6...2e27             BTC   SHORT    $4.17M  46,318.50  47,078.70        1.64%  $31.0K  40x
0x89c3...bb17             BTC   SHORT    $2.76M  46,318.50  48,062.97        3.77%  $46.2K  30x
0xdfb6...294d             BTC   SHORT    $1.14M  46,318.50  48,144.81        3.94%   $2.9K  40x
yuletide (0x5cfd...9b7b)  XRP   SHORT   $204.0K   0.782945   0.825995        5.50%  -$3.5K  10x
```

### Whale wallet inspection (`wallet`)

```text
$ node dist/cli.js wallet --address 0xd5e651072b526b8928cc83b4641575b8c3a42e27 --fills 5
Hyperliquid whale wallet (mainnet): 0xd5e651072b526b8928cc83b4641575b8c3a42e27
Equity: $122,200.84  |  Notional: $4.17M  |  Margin ratio: 85.37%  |  Withdrawable: $0.00  |  Open orders: 6

Open positions (1):
Coin  Side      Size  Notional      Entry       Mark     Liq px  Dist to liq    uPnL        Lev
----  -----  -------  --------  ---------  ---------  ---------  -----------  ------  ---------
BTC   SHORT  90.1067    $4.17M  46,663.60  46,309.50  47,078.70        1.66%  $31.8K  40x cross
```

### Live whale trade stream (`trades`)

```text
$ node dist/cli.js trades --coins BTC,ETH,SOL,HYPE --min-usd 10000 --duration 8
Streaming Hyperliquid mainnet whale trades for BTC, ETH, SOL, HYPE (min $10,000, 8s window)

2026-12-20 10:34:18Z  BTC     BUY      $15.9K  (0.34308 @ 46,344.00)  buyer 0x7343...03a9  seller 0x78dc...629c
2026-12-20 10:34:18Z  ETH     BUY      $40.0K  (25.7964 @ 1,550.60)  buyer 0xc56c...0fdf  seller 0xba5f...806a
2026-12-20 10:34:34Z  ETH     BUY      $80.0K  (51.5996 @ 1,550.40)  buyer 0xe668...b5ca  seller 0x4e60...8f95
```

## Command reference

### `trades`

- `--coins <CSV>`: comma-separated perp symbols (default `BTC,ETH,SOL,HYPE`).
- `--min-usd <number>`: minimum USD notional per trade (default `50000`).
- `--duration <seconds>`: exit cleanly after a fixed number of seconds.
- `--webhook <url>`: optional HTTPS webhook URL (dry-run unless `--live` is passed).
- `--live`: enable outbound POST requests to `--webhook`.
- `--json`: emit one JSON object per line (NDJSON).
- `--testnet`: connect to Hyperliquid testnet WebSocket.

### `leaderboard`

- `--window <day|week|month|allTime>`: performance window (default `month`).
- `--sort <pnl|roi|volume|account-value>`: ranking metric (default `pnl`).
- `--min-account-value <usd>`: minimum account equity in USD (default `100000`).
- `--limit <n>`: maximum rows to display (default `20`).
- `--json`, `--testnet`.

### `wallet`

- `--address <0x...>`: public 42-character Hyperliquid address (falls back to `HYPERLIQUID_WHALE_ADDRESS`).
- `--fills <n>`: number of recent fills to display (default `10`).
- `--json`, `--testnet`.

### `liquidations`

- `--addresses <0x...,0x...>`: explicit comma-separated addresses to scan. When omitted, scans the top leaderboard whales.
- `--top <n>`: number of leaderboard whales to scan when `--addresses` is omitted (default `25`).
- `--window <day|week|month|allTime>`: leaderboard window (default `day`).
- `--sort <roi|pnl|volume|account-value>`: leaderboard ranking used to pick wallets (default `roi`).
- `--min-account-value <usd>`: minimum equity for leaderboard wallets (default `50000`).
- `--min-notional <usd>`: minimum position notional in USD (default `10000`).
- `--max-dist-pct <pct>`: maximum percentage distance from mark price to liquidation price (default `25`).
- `--limit <n>`: maximum positions to display (default `25`).
- `--json`, `--testnet`.

### `watch`

- `--address <0x...>` or `--addresses <0x...,0x...>`: public wallet addresses to subscribe to on `userFills`.
- `--top <n>`: automatically watch the top `n` leaderboard whales by 24h volume.
- `--min-usd <number>`: minimum USD notional per fill (default `10000`).
- `--include-snapshot`: also emit the initial historical fill snapshot on connect.
- `--duration <seconds>`: stop after a fixed window.
- `--webhook <url>`, `--live`, `--json`, `--testnet`.

## Development

```bash
npm run typecheck
npm test
npm run build
```

## Links

- [Hyperliquid SDK docs](https://docs.siebly.com/hyperliquid/)
- [Siebly SDK overview](https://siebly.com) and [siebly.io](https://siebly.io)
- [`@siebly/hyperliquid-api` on npm](https://www.npmjs.com/package/@siebly/hyperliquid-api)
- Want to mirror whale fills automatically? See [`harbourlark/hyperliquid-copy-trading-bot`](https://github.com/harbourlark/hyperliquid-copy-trading-bot)

## Licence

MIT
