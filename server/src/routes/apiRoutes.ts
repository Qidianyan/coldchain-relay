import { FastifyInstance, FastifyRequest } from 'fastify';
import { RelayRuntimeHub } from '../engine/turnController.js';
import { buildConversationRelayTwiml } from '../protocol/twiml.js';
import { isLoopbackHost, reconstructPublicUrl } from '../protocol/signature.js';

function resolvePreviewUrls(req: FastifyRequest, hub: RelayRuntimeHub): { wsUrl: string; actionUrl: string; twimlUrl: string } {
  const forwardedHost = Array.isArray(req.headers['x-forwarded-host'])
    ? req.headers['x-forwarded-host'][0]
    : req.headers['x-forwarded-host'];
  const hostHeader = forwardedHost || (Array.isArray(req.headers.host) ? req.headers.host[0] : req.headers.host) || '';

  if (hub.config.publicBaseUrl || (hostHeader && !isLoopbackHost(hostHeader))) {
    return {
      wsUrl: reconstructPublicUrl({
        publicBaseUrl: hub.config.publicBaseUrl,
        headers: req.headers,
        rawUrl: '/ws',
        isWebSocket: true
      }),
      actionUrl: reconstructPublicUrl({
        publicBaseUrl: hub.config.publicBaseUrl,
        headers: req.headers,
        rawUrl: '/twiml/action',
        isWebSocket: false
      }),
      twimlUrl: reconstructPublicUrl({
        publicBaseUrl: hub.config.publicBaseUrl,
        headers: req.headers,
        rawUrl: '/twiml',
        isWebSocket: false
      })
    };
  }

  return {
    wsUrl: 'wss://coldchain-relay.onrender.com/ws',
    actionUrl: 'https://coldchain-relay.onrender.com/twiml/action',
    twimlUrl: 'https://coldchain-relay.onrender.com/twiml'
  };
}

export function registerApiRoutes(app: FastifyInstance, hub: RelayRuntimeHub): void {
  const buildHealthPayload = (req: FastifyRequest) => {
    const chain = hub.ledger.verifyAuditChain();
    const urls = resolvePreviewUrls(req, hub);
    return {
      ok: true,
      status: chain.valid ? 'healthy' : 'degraded',
      service: 'ColdChainRelay',
      region: 'Singapore',
      protocol: 'Twilio ConversationRelay WebSocket v1',
      llmProvider: hub.config.llmProvider,
      signatureEnforcement: hub.config.enforceTwilioSignature,
      publicWsUrl: urls.wsUrl,
      publicTwimlUrl: urls.twimlUrl,
      auditChainValid: chain.valid,
      auditEntries: chain.totalEntries,
      timestamp: new Date().toISOString()
    };
  };

  // Fastify 5 automatically exposes matching HEAD routes for every GET route (exposeHeadRoutes: true)
  app.get('/healthz', async (req) => buildHealthPayload(req));
  app.get('/api/health', async (req) => buildHealthPayload(req));

  app.get('/api/state', async (req) => {
    const chain = hub.ledger.verifyAuditChain();
    const lots = hub.ledger.listLots();
    const incidents = hub.ledger.listIncidents(30);
    const auditChain = hub.ledger.listAuditChain(40);
    const smsOutbox = hub.ledger.listSmsOutbox(20);
    const sessions = hub.getSessions();
    const latencySummary = hub.computeLatencySummary();
    const urls = resolvePreviewUrls(req, hub);
    const twimlPreview = buildConversationRelayTwiml({
      config: hub.config,
      wsUrl: urls.wsUrl,
      actionUrl: urls.actionUrl,
      callerFrom: '+6569990408',
      hubRegion: 'SG-TUAS-01'
    });

    return {
      service: {
        name: 'ColdChainRelay',
        region: 'Singapore',
        llmProvider: hub.config.llmProvider,
        enforceTwilioSignature: hub.config.enforceTwilioSignature,
        twilioSendLiveSms: hub.config.twilioSendLiveSms,
        complianceProfile: 'FDA 21 CFR Part 11 · GDP Cold-Chain',
        publicWsUrl: urls.wsUrl,
        publicTwimlUrl: urls.twimlUrl
      },
      lots,
      incidents,
      auditChain,
      auditVerification: chain,
      smsOutbox,
      sessions,
      latencySummary,
      twimlPreview
    };
  });

  app.get('/api/lots', async () => ({
    lots: hub.ledger.listLots()
  }));

  app.get('/api/incidents', async () => ({
    incidents: hub.ledger.listIncidents(50)
  }));

  app.get('/api/sms', async () => ({
    smsOutbox: hub.ledger.listSmsOutbox(50)
  }));

  app.get('/api/audit/verify', async () => hub.ledger.verifyAuditChain());

  app.post('/api/reset', async () => {
    hub.ledger.resetDemoState();
    hub.resetTelemetry();
    hub.notifyLedgerUpdated('demo_reset');
    return { ok: true, resetAt: new Date().toISOString() };
  });
}
