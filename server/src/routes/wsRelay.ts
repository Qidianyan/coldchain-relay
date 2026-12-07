import { FastifyInstance } from 'fastify';
import type { WebSocket } from 'ws';
import { ConversationTurnController, RelayRuntimeHub } from '../engine/turnController.js';
import { ConversationRelayInboundMessage, ConversationRelayOutboundMessage } from '../protocol/types.js';
import { reconstructPublicUrl, validateTwilioSignature } from '../protocol/signature.js';

function safeSendJson(socket: WebSocket, payload: unknown): void {
  if (socket.readyState === socket.OPEN) {
    socket.send(JSON.stringify(payload));
  }
}

export function registerWebSocketRoutes(app: FastifyInstance, hub: RelayRuntimeHub): void {
  /**
   * Primary Twilio ConversationRelay WebSocket endpoint (`wss://<host>/ws`).
   * Handles real Twilio phone sessions AND the browser live ConversationRelay simulator
   * over the exact same wire protocol!
   */
  app.get('/ws', { websocket: true }, (socket, req) => {
    const signatureHeader = req.headers['x-twilio-signature'];
    const providedSig = Array.isArray(signatureHeader) ? signatureHeader[0] : signatureHeader;
    const reconstructedUrl = reconstructPublicUrl({
      publicBaseUrl: hub.config.publicBaseUrl,
      headers: req.headers,
      rawUrl: req.url,
      isWebSocket: true
    });

    let signatureVerified = false;
    if (hub.config.twilioAuthToken && providedSig) {
      signatureVerified = validateTwilioSignature(hub.config.twilioAuthToken, providedSig, reconstructedUrl, {});
    }

    if (hub.config.enforceTwilioSignature && !signatureVerified) {
      socket.close(4003, 'Invalid X-Twilio-Signature');
      return;
    }

    const controller = new ConversationTurnController({
      hub,
      signatureVerified,
      send: (msg: ConversationRelayOutboundMessage) => safeSendJson(socket, msg)
    });

    socket.on('message', (raw: Buffer | ArrayBuffer | Buffer[]) => {
      const text = Buffer.isBuffer(raw)
        ? raw.toString('utf8')
        : Array.isArray(raw)
          ? Buffer.concat(raw).toString('utf8')
          : Buffer.from(raw).toString('utf8');

      let parsed: ConversationRelayInboundMessage;
      try {
        parsed = JSON.parse(text) as ConversationRelayInboundMessage;
      } catch {
        return;
      }

      if (!parsed || typeof parsed !== 'object' || typeof parsed.type !== 'string') {
        return;
      }

      // Deliberately non-blocking dispatch so `interrupt` and `dtmf` frames preempt
      // any in-flight streaming turn on the immediate event-loop tick (<5ms cancel)!
      void controller.handleInbound(parsed).catch(() => {
        // isolate per-frame errors so a live call socket never crashes the server
      });
    });

    socket.on('close', () => {
      controller.dispose();
    });

    socket.on('error', () => {
      controller.dispose();
    });
  });

  /**
   * Read-only live operator telemetry stream (`ws://<host>/ws/monitor`).
   * Broadcasts ConversationRelay frames, TTFT/barge-in latency samples, session updates,
   * and SQLite ledger mutation events to the Dispatch Console UI in real time.
   */
  app.get('/ws/monitor', { websocket: true }, (socket) => {
    // Hydrate newly connected console with current state snapshot immediately
    safeSendJson(socket, {
      event: 'init',
      data: {
        sessions: hub.getSessions(),
        frames: hub.getRecentFrames(80),
        latencies: hub.getRecentLatencies(80),
        summary: hub.computeLatencySummary()
      }
    });

    const unsubscribe = hub.subscribeMonitor((evt) => {
      safeSendJson(socket, evt);
    });

    socket.on('close', () => unsubscribe());
    socket.on('error', () => unsubscribe());
  });
}
