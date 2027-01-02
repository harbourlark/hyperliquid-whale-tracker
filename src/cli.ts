#!/usr/bin/env node
import { helpText, parseArgs } from './args.js';
import { loadDotEnv } from './client.js';
import { runLeaderboard } from './commands/leaderboard.js';
import { runLiquidations } from './commands/liquidations.js';
import { runExposure } from './commands/exposure.js';
import { runTrades } from './commands/trades.js';
import { runWallet } from './commands/wallet.js';
import { runFunding } from './commands/funding.js';
import { runWatch } from './commands/watch.js';
import { runOrders } from './commands/orders.js';
import { runLedger } from './commands/ledger.js';

process.stdout.on('error', (err: NodeJS.ErrnoException) => {
  if (err.code === 'EPIPE') {
    process.exit(0);
  }
});

async function main(): Promise<void> {
  loadDotEnv();
  const options = parseArgs(process.argv.slice(2));

  switch (options.command) {
    case 'help':
      console.log(helpText());
      return;
    case 'trades':
      await runTrades(options);
      return;
    case 'leaderboard':
      await runLeaderboard(options);
      return;
    case 'wallet':
      await runWallet(options);
      return;
    case 'liquidations':
      await runLiquidations(options);
      return;
    case 'funding':
      await runFunding(options);
      return;
    case 'exposure':
      await runExposure(options);
      return;
    case 'orders':
      await runOrders(options);
      return;
    case 'ledger':
      await runLedger(options);
      return;
    case 'watch':
      await runWatch(options);
      return;
  }
}

main().catch((err: unknown) => {
  const message = err instanceof Error ? err.message : String(err);
  console.error('Error: ' + message);
  process.exitCode = 1;
});
