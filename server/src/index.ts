import { createColdChainServer } from './app.js';

async function main() {
  const ctx = await createColdChainServer();
  const address = await ctx.app.listen({
    port: ctx.config.port,
    host: ctx.config.host
  });

  console.log(
    JSON.stringify({
      event: 'coldchain_relay_started',
      address,
      llmProvider: ctx.config.llmProvider,
      signatureEnforcement: ctx.config.enforceTwilioSignature,
      sqliteDbPath: ctx.config.sqliteDbPath
    })
  );

  const shutdown = async () => {
    await ctx.closeAll();
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());
}

void main();
