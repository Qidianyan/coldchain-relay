import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { createColdChainServer, ColdChainServerContext } from '../src/app.js';
import { computeTwilioSignature } from '../src/protocol/signature.js';
import { containsPciOrSecret } from '../src/protocol/pciGuard.js';
import { ConversationRelayOutboundMessage } from '../src/protocol/types.js';

function waitForOpen(ws: WebSocket): Promise<void> {
  return new Promise((resolve, reject) => {
    ws.once('open', () => resolve());
    ws.once('error', reject);
  });
}

function collectUntil(
  ws: WebSocket,
  predicate: (frames: ConversationRelayOutboundMessage[]) => boolean,
  timeoutMs = 5000
): Promise<ConversationRelayOutboundMessage[]> {
  return new Promise((resolve, reject) => {
    const frames: ConversationRelayOutboundMessage[] = [];
    const timer = setTimeout(() => {
      ws.off('message', onMsg);
      reject(new Error(`Timed out waiting for WS frames. Received ${frames.length}: ${JSON.stringify(frames.slice(-3))}`));
    }, timeoutMs);

    const onMsg = (raw: WebSocket.RawData) => {
      const parsed = JSON.parse(raw.toString('utf8')) as ConversationRelayOutboundMessage;
      frames.push(parsed);
      if (predicate(frames)) {
        clearTimeout(timer);
        ws.off('message', onMsg);
        resolve(frames);
      }
    };
    ws.on('message', onMsg);
  });
}

describe('Real WebSocket ConversationRelay Full-Duplex Protocol E2E', () => {
  const contexts: ColdChainServerContext[] = [];
  const tmpDirs: string[] = [];

  afterEach(async () => {
    while (contexts.length > 0) {
      await contexts.pop()?.closeAll();
    }
    while (tmpDirs.length > 0) {
      fs.rmSync(tmpDirs.pop()!, { recursive: true, force: true });
    }
  });

  async function bootServer(overrides: Parameters<typeof createColdChainServer>[0] = {}) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'coldchain-e2e-'));
    tmpDirs.push(dir);
    const ctx = await createColdChainServer({
      sqliteDbPath: path.join(dir, 'coldchain.db'),
      tokenPacingMs: 18,
      ...overrides
    });
    contexts.push(ctx);
    const addr = await ctx.app.listen({ port: 0, host: '127.0.0.1' });
    const parsedUrl = new URL(addr);
    return { ctx, baseUrl: addr, wsBaseUrl: `ws://127.0.0.1:${parsedUrl.port}` };
  }

  it('executes full ConversationRelay lifecycle: setup -> prompt -> mid-stream barge-in -> spoken-prefix reconciliation -> DTMF PIN ACID commit -> SMS receipt -> language switch -> QA handoff + /twiml/action', async () => {
    const { ctx, baseUrl, wsBaseUrl } = await bootServer();

    // 1. Verify /twiml endpoint returns valid ConversationRelay XML
    const twimlRes = await fetch(`${baseUrl}/twiml`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ From: '+6569990408', CallSid: 'CA-E2E-0001' }).toString()
    });
    expect(twimlRes.status).toBe(200);
    const twimlXml = await twimlRes.text();
    expect(twimlXml).toContain('<ConversationRelay');
    expect(twimlXml).toContain('/twiml/action');

    // 2. Open real WebSocket to /ws
    const ws = new WebSocket(`${wsBaseUrl}/ws`);
    await waitForOpen(ws);

    ws.send(
      JSON.stringify({
        type: 'setup',
        sessionId: 'VX-E2E-001',
        callSid: 'CA-E2E-0001',
        from: '+6569990408',
        to: '+6569990400',
        customParameters: { hubRegion: 'SG-TUAS-01', pacingMs: '22' }
      })
    );

    // 3. Send initial prompt and trigger mid-stream BARGE-IN after 2 token chunks!
    const firstTwoTokensPromise = collectUntil(
      ws,
      (frames) => frames.filter((f) => f.type === 'text' && !f.last).length >= 2
    );
    ws.send(
      JSON.stringify({
        type: 'prompt',
        voicePrompt: 'Check telemetry status on Lot 402 please.',
        lang: 'en-US',
        last: true
      })
    );
    const partialFrames = await firstTwoTokensPromise;
    const spokenSoFar = partialFrames
      .filter((f): f is Extract<ConversationRelayOutboundMessage, { type: 'text' }> => f.type === 'text')
      .map((f) => f.token)
      .join('')
      .trim();

    // Fire real Twilio interrupt frame with utteranceUntilInterrupt!
    ws.send(
      JSON.stringify({
        type: 'interrupt',
        utteranceUntilInterrupt: spokenSoFar,
        durationUntilInterruptMs: 680,
        interruptType: 'SPEECH'
      })
    );

    // Wait briefly to confirm aborted stream emits ZERO extra tokens
    await new Promise((r) => setTimeout(r, 80));
    const sessionsAfterInterrupt = ctx.hub.getSessions();
    expect(sessionsAfterInterrupt[0].interruptionCount).toBe(1);
    const interruptedEntry = sessionsAfterInterrupt[0].transcript.find((t) => t.interrupted);
    expect(interruptedEntry).toBeDefined();
    expect(interruptedEntry!.spokenPrefix).toBe(spokenSoFar);
    expect(interruptedEntry!.durationUntilInterruptMs).toBe(680);

    const bargeLatency = ctx.hub.getRecentLatencies(20).find((l) => l.kind === 'barge_in_cancel');
    expect(bargeLatency).toBeDefined();
    expect(bargeLatency!.durationMs).toBeLessThan(50);

    // 4. Send corrected excursion prompt for LOT-SG-408 at 9.6°C
    const armedTurnPromise = collectUntil(ws, (frames) => frames.some((f) => f.type === 'text' && f.last));
    ws.send(
      JSON.stringify({
        type: 'prompt',
        voicePrompt: 'Wait stop, not 402. It is Lot 408 and cabin spiked to 9.6 Celsius. Dispatch backup reefer now.',
        lang: 'en-US',
        last: true
      })
    );
    const armedFrames = await armedTurnPromise;
    const armedFullText = armedFrames
      .filter((f): f is Extract<ConversationRelayOutboundMessage, { type: 'text' }> => f.type === 'text')
      .map((f) => f.token)
      .join('');
    expect(armedFullText).toContain('LOT-SG-408');
    expect(armedFullText).toContain('9.6');
    expect(armedFullText).toContain('PIN');

    // Crucial SafetyFirewall invariant: SQLite MUST NOT mutate before DTMF PIN!
    expect(ctx.ledger.getLot('LOT-SG-408')!.status).toBe('IN_TRANSIT');

    // 5. Attempt spoken PIN aloud -> MUST be blocked by SafetyFirewall!
    const spokenPinTurn = collectUntil(ws, (frames) => frames.some((f) => f.type === 'text' && f.last));
    ws.send(
      JSON.stringify({
        type: 'prompt',
        voicePrompt: 'My PIN is 7429.',
        lang: 'en-US',
        last: true
      })
    );
    const spokenPinFrames = await spokenPinTurn;
    const spokenPinReply = spokenPinFrames
      .filter((f): f is Extract<ConversationRelayOutboundMessage, { type: 'text' }> => f.type === 'text')
      .map((f) => f.token)
      .join('');
    expect(spokenPinReply.toLowerCase()).toContain('blocks spoken authorization');
    expect(ctx.ledger.getLot('LOT-SG-408')!.status).toBe('IN_TRANSIT');

    // 6. Enter real 4-digit DTMF PIN (7-4-2-9) over ConversationRelay dtmf frames!
    const commitTurnPromise = collectUntil(ws, (frames) => frames.some((f) => f.type === 'text' && f.last));
    for (const digit of ['7', '4', '2', '9']) {
      ws.send(JSON.stringify({ type: 'dtmf', digit }));
    }
    const commitFrames = await commitTurnPromise;
    const commitReply = commitFrames
      .filter((f): f is Extract<ConversationRelayOutboundMessage, { type: 'text' }> => f.type === 'text')
      .map((f) => f.token)
      .join('');
    expect(commitReply).toContain('Mateo Lim');
    expect(commitReply).toContain('committed to the GDP ledger');

    // Verify SQLite ACID update + Incident + SMS Receipt + Valid SHA-256 Audit Chain!
    const updatedLot = ctx.ledger.getLot('LOT-SG-408')!;
    expect(updatedLot.status).toBe('BACKUP_DISPATCHED');
    expect(updatedLot.current_temp_c).toBe(9.6);
    expect(ctx.ledger.listIncidents(10).length).toBe(1);
    expect(ctx.ledger.listIncidents(10)[0].dtmf_verified).toBe(1);
    expect(ctx.ledger.listSmsOutbox(10).length).toBe(1);
    expect(ctx.ledger.listSmsOutbox(10)[0].body).toContain('LOT-SG-408');
    expect(ctx.ledger.verifyAuditChain().valid).toBe(true);

    // 7. Dynamic mid-call language switch -> emits ConversationRelay { type: "language" }
    const langSwitchPromise = collectUntil(ws, (frames) => frames.some((f) => f.type === 'text' && f.last));
    ws.send(
      JSON.stringify({
        type: 'prompt',
        voicePrompt: 'Switch language to Spanish please.',
        lang: 'en-US',
        last: true
      })
    );
    const langFrames = await langSwitchPromise;
    const langCtrl = langFrames.find((f) => f.type === 'language');
    expect(langCtrl).toEqual({
      type: 'language',
      ttsLanguage: 'es-ES',
      transcriptionLanguage: 'es-ES'
    });

    // 8. QA Supervisor escalation -> emits { type: "end", handoffData } & feeds /twiml/action
    const handoffPromise = collectUntil(ws, (frames) => frames.some((f) => f.type === 'end'));
    ws.send(
      JSON.stringify({
        type: 'prompt',
        voicePrompt: 'Connect me to the QA supervisor immediately.',
        lang: 'en-US',
        last: true
      })
    );
    const handoffFrames = await handoffPromise;
    const endFrame = handoffFrames.find(
      (f): f is Extract<ConversationRelayOutboundMessage, { type: 'end' }> => f.type === 'end'
    );
    expect(endFrame).toBeDefined();
    expect(typeof endFrame!.handoffData).toBe('string');
    const parsedHandoff = JSON.parse(endFrame!.handoffData!);
    expect(parsedHandoff.reasonCode).toBe('caller_requested_qa_handoff');
    expect(parsedHandoff.lotId).toBe('LOT-SG-408');
    expect(parsedHandoff.auditChainHead).toHaveLength(16);

    const actionRes = await fetch(`${baseUrl}/twiml/action`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        CallSid: 'CA-E2E-0001',
        HandoffData: endFrame!.handoffData!
      }).toString()
    });
    expect(actionRes.status).toBe(200);
    const actionXml = await actionRes.text();
    expect(actionXml).toContain('<Dial');
    expect(ctx.ledger.verifyAuditChain().valid).toBe(true);

    ws.close();
  });

  it('enforces X-Twilio-Signature on both /twiml HTTP and /ws WebSocket when enabled', async () => {
    const authToken = 'strict-hmac-test-token';
    const { baseUrl, wsBaseUrl } = await bootServer({
      enforceTwilioSignature: true,
      twilioAuthToken: authToken,
      publicBaseUrl: 'https://coldchain-verify.example.sg'
    });

    // Unsigned HTTP POST -> 403 Forbidden
    const badHttp = await fetch(`${baseUrl}/twiml`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'From=%2B6569990408'
    });
    expect(badHttp.status).toBe(403);

    // Properly signed HTTP POST -> 200 OK
    const httpSig = computeTwilioSignature(authToken, 'https://coldchain-verify.example.sg/twiml', {
      From: '+6569990408'
    });
    const goodHttp = await fetch(`${baseUrl}/twiml`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'x-twilio-signature': httpSig
      },
      body: 'From=%2B6569990408'
    });
    expect(goodHttp.status).toBe(200);

    // Unsigned WS -> rejected with close code 4003
    const badWs = new WebSocket(`${wsBaseUrl}/ws`);
    const closeCode = await new Promise<number>((resolve) => {
      badWs.once('close', (code) => resolve(code));
    });
    expect(closeCode).toBe(4003);

    // Properly signed WS -> accepted and processes setup
    const wsSig = computeTwilioSignature(authToken, 'wss://coldchain-verify.example.sg/ws', {});
    const goodWs = new WebSocket(`${wsBaseUrl}/ws`, {
      headers: { 'x-twilio-signature': wsSig }
    });
    await waitForOpen(goodWs);
    goodWs.close();
  });

  it('serves GET & HEAD /healthz and derives wss:// TwiML + WS signature URLs from reverse-proxy TLS headers without PUBLIC_BASE_URL', async () => {
    const authToken = 'render-proxy-hmac-token';
    const { baseUrl, wsBaseUrl } = await bootServer({
      publicBaseUrl: '',
      enforceTwilioSignature: true,
      twilioAuthToken: authToken
    });

    // 1. GET & HEAD /healthz readiness checks
    const getHealth = await fetch(`${baseUrl}/healthz`, {
      headers: {
        'x-forwarded-proto': 'https',
        'x-forwarded-host': 'coldchain-relay.onrender.com'
      }
    });
    expect(getHealth.status).toBe(200);
    const healthJson = (await getHealth.json()) as {
      ok: boolean;
      status: string;
      publicWsUrl: string;
      auditChainValid: boolean;
    };
    expect(healthJson.ok).toBe(true);
    expect(healthJson.status).toBe('healthy');
    expect(healthJson.auditChainValid).toBe(true);
    expect(healthJson.publicWsUrl).toBe('wss://coldchain-relay.onrender.com/ws');

    const headHealth = await fetch(`${baseUrl}/healthz`, { method: 'HEAD' });
    expect(headHealth.status).toBe(200);

    // 2. Proxied POST /twiml derives wss://coldchain-relay.onrender.com/ws & validates HMAC
    const twimlParams = { From: '+6569990408', CallSid: 'CA-RENDER-001' };
    const twimlSig = computeTwilioSignature(authToken, 'https://coldchain-relay.onrender.com/twiml', twimlParams);
    const twimlRes = await fetch(`${baseUrl}/twiml`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'x-forwarded-proto': 'https',
        'x-forwarded-host': 'coldchain-relay.onrender.com',
        'x-twilio-signature': twimlSig
      },
      body: new URLSearchParams(twimlParams).toString()
    });
    expect(twimlRes.status).toBe(200);
    const twimlXml = await twimlRes.text();
    expect(twimlXml).toContain('url="wss://coldchain-relay.onrender.com/ws"');
    expect(twimlXml).toContain('action="https://coldchain-relay.onrender.com/twiml/action"');

    // 3. Proxied WebSocket handshake validates HMAC against wss://coldchain-relay.onrender.com/ws
    const wsSig = computeTwilioSignature(authToken, 'wss://coldchain-relay.onrender.com/ws', {});
    const proxiedWs = new WebSocket(`${wsBaseUrl}/ws`, {
      headers: {
        'x-forwarded-proto': 'https',
        'x-forwarded-host': 'coldchain-relay.onrender.com',
        'x-twilio-signature': wsSig
      }
    });
    await waitForOpen(proxiedWs);

    // 4. Verify zero-PCI invariant on live ConversationRelay { type: "end", handoffData }
    proxiedWs.send(
      JSON.stringify({
        type: 'setup',
        sessionId: 'VX-RENDER-01',
        callSid: 'CA-RENDER-001',
        from: '+6569990408',
        to: '+6569990400'
      })
    );
    const endPromise = collectUntil(proxiedWs, (frames) => frames.some((f) => f.type === 'end'));
    proxiedWs.send(
      JSON.stringify({
        type: 'prompt',
        voicePrompt: `Escalate Lot 408 to QA supervisor now, my card is ${['4111', '1111', '1111', '1111'].join('-')} CVV 942.`,
        lang: 'en-US',
        last: true
      })
    );
    const endFrames = await endPromise;
    const endMsg = endFrames.find(
      (f): f is Extract<ConversationRelayOutboundMessage, { type: 'end' }> => f.type === 'end'
    );
    expect(endMsg).toBeDefined();
    expect(containsPciOrSecret(endMsg!.handoffData!).violated).toBe(false);
    expect(endMsg!.handoffData!).not.toContain('4111');
    proxiedWs.close();
  });
});
