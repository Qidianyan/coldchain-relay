import fs from 'node:fs';
import Fastify, { FastifyInstance } from 'fastify';
import cors from '@fastify/cors';
import formbody from '@fastify/formbody';
import fastifyStatic from '@fastify/static';
import websocket from '@fastify/websocket';
import { AppConfig, loadConfig } from './config.js';
import { ColdChainLedger } from './domain/ledger.js';
import { RelayRuntimeHub } from './engine/turnController.js';
import { registerApiRoutes } from './routes/apiRoutes.js';
import { registerTwimlRoutes } from './routes/twimlRoutes.js';
import { registerWebSocketRoutes } from './routes/wsRelay.js';

export interface ColdChainServerContext {
  app: FastifyInstance;
  config: AppConfig;
  ledger: ColdChainLedger;
  hub: RelayRuntimeHub;
  closeAll: () => Promise<void>;
}

export async function createColdChainServer(overrides: Partial<AppConfig> = {}): Promise<ColdChainServerContext> {
  const config = loadConfig(overrides);
  const ledger = new ColdChainLedger(config.sqliteDbPath);
  const hub = new RelayRuntimeHub(config, ledger);

  const app = Fastify({
    logger: false,
    trustProxy: true
  });

  await app.register(cors, {
    origin: true,
    methods: ['GET', 'POST', 'OPTIONS']
  });
  await app.register(formbody);
  await app.register(websocket, {
    options: {
      maxPayload: 262144
    }
  });

  registerTwimlRoutes(app, hub);
  registerWebSocketRoutes(app, hub);
  registerApiRoutes(app, hub);

  if (fs.existsSync(config.frontendDistDir)) {
    await app.register(fastifyStatic, {
      root: config.frontendDistDir,
      prefix: '/'
    });
    app.setNotFoundHandler((req, reply) => {
      if (
        req.url.startsWith('/api/') ||
        req.url.startsWith('/twiml') ||
        req.url.startsWith('/ws') ||
        req.url.startsWith('/healthz')
      ) {
        reply.code(404).send({ error: 'Not Found' });
        return;
      }
      reply.sendFile('index.html');
    });
  }

  const closeAll = async () => {
    await app.close();
    ledger.close();
  };

  return { app, config, ledger, hub, closeAll };
}
