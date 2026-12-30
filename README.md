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
| `liquidations` | Scan top leaderboard or custom whale watchlists and rank open positions closest to liquidation | REST (`getAllMids`, `getPerpAccountSummary`) |
| `funding` | Summarise funding payments received and paid by public wallets | REST (`getUserFundingHistory`) |
| `exposure` | Aggregate whale long and short positions by perpetual market and compare saved snapshots across the default and HIP-3 DEXs | REST (`getPerpAccountSummary`, `getPerpDexs`) |
| `watch` | Stream live `userFills` for labelled whale watchlists or public `0x...` wallets | WebSocket (`userFills`) |

Every command supports `--testnet` and `--json` (or NDJSON for streaming commands). Watchlist files (`--wallets-file`), structured JSONL/CSV export (`--out`, `--format`), and webhook alert delivery (`--webhook`, `--webhook-dry-run`, `--live`) are built in for monitoring and backtesting workflows.

## Quick start

Requires Node.js 20 or newer.

From npm, with Node.js 20 or newer:

```bash
# Run without installing
npx --yes hyperliquid-whale-tracker --help

# Or install globally, which adds the hl-whale command
npm install -g hyperliquid-whale-tracker
hl-whale --help
```

Or from a clone of this repository:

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

# Scan leveraged whale positions closest to liquidation and export a CSV snapshot
node dist/cli.js liquidations --top 25 --max-dist-pct 25 --min-notional 10000 --out ./risks.csv --format csv

# Inspect a public 0x whale wallet
node dist/cli.js wallet --address 0xd5e651072b526b8928cc83b4641575b8c3a42e27 --fills 5

# Stream live whale trades over $50,000 and preview webhook alert payloads
node dist/cli.js trades --coins BTC,ETH,SOL,HYPE --min-usd 50000 --webhook-dry-run --out ./trades.jsonl

# Watch live fills from a labelled whale watchlist file
node dist/cli.js watch --wallets-file ./whales.txt --min-usd 10000 --out ./fills.jsonl
```

## Watchlist files (`--wallets-file`)

Both `watch` and `liquidations` accept `--wallets-file <path>` alongside `--wallets` / `--addresses`. Addresses are validated, normalised, and deduplicated while preserving wallet labels in terminal output, JSON records, webhook payloads, and exports.

Plain text format (`whales.txt`):

```text
# Labelled Hyperliquid whale watchlist
0x7839e2f2c375dd2935193f2736167514efff9916 # Top BTC Whale
0xecb63caa47c7c4e77f60f1ce858cf28dc2b82b00 # ETH Swing Desk
```

JSON format (`whales.json`):

```json
[
  { "address": "0x7839e2f2c375dd2935193f2736167514efff9916", "label": "Top BTC Whale" },
  { "address": "0xecb63caa47c7c4e77f60f1ce858cf28dc2b82b00", "label": "ETH Swing Desk" }
]
```

## Webhook alerts and structured export

- **Webhook alerts**: pass `--webhook <url>` with `--min-usd <n>` on `watch` or `trades`. Payloads include `content`, `text`, `source`, `network`, `kind`, `timestamp`, `summary`, and `data`. Outbound POST requests use a 10 second timeout with automatic retries on HTTP 429, 5xx, and transient network errors. Use `--webhook-dry-run` to print formatted JSON payloads locally without sending HTTP requests, and pass `--live` when ready to deliver live alerts.
- **Structured export**: pass `--out <path>` with optional `--format jsonl|csv` on `watch`, `trades`, or `liquidations`. When `--format` is omitted, `.csv` paths export RFC 4180 CSV (writing headers once) and all other paths append JSONL records for downstream analysis or backtesting.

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
- `--webhook-dry-run`: print formatted JSON webhook alert payloads without sending HTTP requests.
- `--live`: enable outbound POST requests to `--webhook` (with timeout and retry guard).
- `--out <path>`: append matching whale trades to a JSONL or CSV file.
- `--format <jsonl|csv>`: export format for `--out` (inferred from file extension by default).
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

- `--wallets <0x...,0x...>` (or `--addresses`): explicit comma-separated addresses to scan.
- `--wallets-file <path>`: load labelled `0x...` wallet addresses from a plain text or JSON file.
- `--top <n>`: number of leaderboard whales to scan when no explicit wallets are given (default `25`).
- `--window <day|week|month|allTime>`: leaderboard window (default `day`).
- `--sort <roi|pnl|volume|account-value>`: leaderboard ranking used to pick wallets (default `roi`).
- `--min-account-value <usd>`: minimum equity for leaderboard wallets (default `50000`).
- `--min-notional <usd>`: minimum position notional in USD (default `10000`).
- `--max-dist-pct <pct>`: maximum percentage distance from mark price to liquidation price (default `25`).
- `--limit <n>`: maximum positions to display (default `25`).
- `--out <path>`, `--format <jsonl|csv>`: append ranked position snapshots to a JSONL or CSV file.
- `--json`, `--testnet`.

### `watch`

- `--wallets <0x...,0x...>` (or `--address` / `--addresses`): public wallet addresses to subscribe to on `userFills`.
- `--wallets-file <path>`: load labelled `0x...` wallet addresses from a plain text or JSON file (can be combined with `--wallets`).
- `--top <n>`: automatically watch the top `n` leaderboard whales by 24h volume.
- `--min-usd <number>`: minimum USD notional per fill (default `10000`).
- `--include-snapshot`: also emit the initial historical fill snapshot on connect.
- `--duration <seconds>`: stop after a fixed window.
- `--webhook <url>`, `--webhook-dry-run`, `--live`: deliver or preview JSON webhook alerts for live fills above `--min-usd`.
- `--out <path>`, `--format <jsonl|csv>`: append matching whale fills to a JSONL or CSV file.
- `--json`, `--testnet`.

### `exposure`

Show the combined long and short perpetual exposure of several whale wallets, grouped by market. Without wallet options, the command reads the top 10 leaderboard wallets by monthly trading volume.

```bash
node dist/cli.js exposure --top 10 --snapshot ./whales.json

# Run again later to see positions that were opened, closed, increased, decreased or flipped
node dist/cli.js exposure --snapshot ./whales.json --out ./changes.csv --export changes

# Include all HIP-3 perpetual DEXs for a custom watchlist
node dist/cli.js exposure --wallets-file ./whales.txt --all-dexes --coins BTC,ETH --json
```

- `--wallets`, `--addresses`, `--address`, `--wallets-file`: custom public wallets.
- `--top <n>`: number of leaderboard wallets (default `10`).
- `--window <day|week|month|allTime>`: leaderboard window (default `month`).
- `--sort <account-value|pnl|roi|volume>`: leaderboard ranking (default `volume`).
- `--min-account-value <usd>`: minimum leaderboard account value (default `100000`).
- `--dexes <names>`: read only the named HIP-3 perpetual DEXs, for example `xyz`. By default, only the main perpetual DEX is read.
- `--all-dexes`: read the main perpetual DEX and every HIP-3 DEX.
- `--coins <coins>`: filter displayed and exported data to these markets.
- `--min-usd <usd>`: minimum gross market exposure, position value in the positions export, or position change value.
- `--limit <n>`: maximum number of markets and changes displayed (default `25`).
- `--snapshot <path>`: save a snapshot if the file does not exist. Later runs reuse its wallets and DEXs and show changes since that snapshot. Filters do not change the saved data.
- `--update`: replace the baseline snapshot with the current positions after comparing them. Without this flag, later runs keep comparing with the same baseline.
- `--out <path>`, `--format <jsonl|csv>`, `--export <positions|changes>`: append individual positions or position changes to a file.
- `--json`, `--testnet`.

The value of a change is the absolute size change multiplied by the current position price, or by the previous price when a position was closed. Price movements alone are not treated as position changes. If a request fails, that wallet and DEX are excluded from the comparison, the command exits with code 2, and no snapshot is saved or replaced.

### `funding`

Read funding payments for one or more public wallets and group them by wallet and market. Positive amounts are funding received; negative net amounts mean the wallet paid more funding than it received.

```sh
hl-whale funding --address 0x... --days 7
hl-whale funding --wallets-file ./whales.txt --days 30 --coins BTC,ETH,xyz:TSLA --details --out ./funding.csv
```

The command reads 7 days by default, supports 1 to 90 days and up to 50 wallets, and follows paginated responses. Exports contain a summary unless `--details` is set. Funding exports never overwrite an existing file. If one wallet cannot be read, the remaining wallets are still reported and the command exits with status 1.

## Development

```bash
npm run typecheck
npm test
npm run build
```

## Links

- [Siebly Hyperliquid SDK docs](https://docs.siebly.com/hyperliquid/)
- [Siebly SDK overview](https://siebly.com) and [siebly.io](https://siebly.io)
- [`@siebly/hyperliquid-api` on npm](https://www.npmjs.com/package/@siebly/hyperliquid-api)
- Want to mirror whale fills automatically? See [`harbourlark/hyperliquid-copy-trading-bot`](https://github.com/harbourlark/hyperliquid-copy-trading-bot)

## Licence

MIT
