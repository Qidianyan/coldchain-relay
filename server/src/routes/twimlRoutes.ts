import { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { RelayRuntimeHub } from '../engine/turnController.js';
import { buildActionHandoffTwiml, buildConversationRelayTwiml } from '../protocol/twiml.js';
import { reconstructPublicUrl, validateTwilioSignature } from '../protocol/signature.js';
import { redactPciAndSecrets } from '../protocol/pciGuard.js';

function verifyHttpTwilioSignature(req: FastifyRequest, hub: RelayRuntimeHub): boolean {
  if (!hub.config.enforceTwilioSignature) return true;
  if (!hub.config.twilioAuthToken) return false;

  const signature = req.headers['x-twilio-signature'];
  const sigStr = Array.isArray(signature) ? signature[0] : signature;
  const fullUrl = reconstructPublicUrl({
    publicBaseUrl: hub.config.publicBaseUrl,
    headers: req.headers,
    rawUrl: req.url,
    isWebSocket: false
  });

  const params: Record<string, string | undefined> = {};
  if (req.method === 'POST' && req.body && typeof req.body === 'object') {
    for (const [k, v] of Object.entries(req.body as Record<string, unknown>)) {
      params[k] = v === undefined || v === null ? '' : String(v);
    }
  }
  return validateTwilioSignature(hub.config.twilioAuthToken, sigStr, fullUrl, params);
}

export function registerTwimlRoutes(app: FastifyInstance, hub: RelayRuntimeHub): void {
  const handleTwiml = async (req: FastifyRequest, reply: FastifyReply) => {
    if (!verifyHttpTwilioSignature(req, hub)) {
      reply.code(403).type('text/plain').send('Invalid X-Twilio-Signature');
      return;
    }

    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, string>;
    const query = (req.query && typeof req.query === 'object' ? req.query : {}) as Record<string, string>;
    const callerFrom = body.From || query.From || 'unknown';
    const hubRegion = query.hub || 'SG-TUAS-01';

    const wsUrl = reconstructPublicUrl({
      publicBaseUrl: hub.config.publicBaseUrl,
      headers: req.headers,
      rawUrl: '/ws',
      isWebSocket: true
    });

    const actionUrl = reconstructPublicUrl({
      publicBaseUrl: hub.config.publicBaseUrl,
      headers: req.headers,
      rawUrl: '/twiml/action',
      isWebSocket: false
    });

    const xml = buildConversationRelayTwiml({
      config: hub.config,
      wsUrl,
      actionUrl,
      callerFrom,
      hubRegion
    });

    reply.code(200).header('Content-Type', 'application/xml; charset=utf-8').send(xml);
  };

  app.post('/twiml', handleTwiml);
  app.get('/twiml', handleTwiml);

  /**
   * Twilio <Connect action="/twiml/action"> callback endpoint.
   * Receives `HandoffData` forwarded from our ConversationRelay `{ type: "end", handoffData }` frame.
   */
  app.post('/twiml/action', async (req, reply) => {
    if (!verifyHttpTwilioSignature(req, hub)) {
      reply.code(403).type('text/plain').send('Invalid X-Twilio-Signature');
      return;
    }

    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, string>;
    const callSid = body.CallSid || 'CA-ACTION-UNKNOWN';
    const rawHandoff = body.HandoffData || body.handoffData || '';

    let reasonCode = 'session_completed';
    let summary = 'Your ColdChainRelay session has completed and all audit events are sealed. Goodbye.';
    let incidentId: string | undefined;
    let lotId = 'UNASSIGNED';

    if (rawHandoff) {
      try {
        const parsed = JSON.parse(rawHandoff) as {
          reasonCode?: string;
          summary?: string;
          incidentId?: string;
          lotId?: string;
        };
        if (parsed.reasonCode) reasonCode = redactPciAndSecrets(String(parsed.reasonCode));
        if (parsed.summary) summary = redactPciAndSecrets(String(parsed.summary));
        if (parsed.incidentId) incidentId = redactPciAndSecrets(String(parsed.incidentId));
        if (parsed.lotId) lotId = redactPciAndSecrets(String(parsed.lotId));
      } catch {
        summary = redactPciAndSecrets(rawHandoff).slice(0, 240);
      }
    }

    hub.ledger.recordAuditEvent({
      callSid,
      lotId,
      eventType: 'TWIML_ACTION_HANDOFF_RECEIVED',
      actor: 'TWILIO_CONNECT_ACTION',
      payload: {
        reasonCode,
        incidentId: incidentId ?? null,
        hasHandoffData: Boolean(rawHandoff)
      }
    });
    hub.notifyLedgerUpdated('twiml_action_handoff');

    const xml = buildActionHandoffTwiml({
      reasonCode,
      summary,
      supervisorNumber: hub.config.twilioQaSupervisorNumber,
      incidentId
    });

    reply.code(200).header('Content-Type', 'application/xml; charset=utf-8').send(xml);
  });
}
