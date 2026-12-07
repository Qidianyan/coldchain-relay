import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { buildActionHandoffTwiml, buildConversationRelayTwiml } from '../src/protocol/twiml.js';
import {
  computeTwilioSignature,
  isLoopbackHost,
  reconstructPublicUrl,
  validateTwilioSignature
} from '../src/protocol/signature.js';
import {
  containsPciOrSecret,
  isLuhnValid,
  redactPciAndSecrets,
  sanitizeZeroPciHandoff
} from '../src/protocol/pciGuard.js';
import { assessThermalExcursion, computeMeanKineticTemperature } from '../src/domain/mkt.js';

describe('Twilio ConversationRelay Protocol & Physics', () => {
  it('generates standards-compliant ConversationRelay TwiML with Deepgram, ElevenLabs, DTMF, and Parameters', () => {
    const config = loadConfig();
    const xml = buildConversationRelayTwiml({
      config,
      wsUrl: 'wss://coldchain.example.sg/ws',
      actionUrl: 'https://coldchain.example.sg/twiml/action',
      callerFrom: '+6569990408',
      hubRegion: 'SG-TUAS-01'
    });

    expect(xml).toContain('<?xml version="1.0" encoding="UTF-8"?>');
    expect(xml).toContain('<Connect action="https://coldchain.example.sg/twiml/action" method="POST">');
    expect(xml).toContain('url="wss://coldchain.example.sg/ws"');
    expect(xml).toContain('interruptible="any"');
    expect(xml).toContain('dtmfDetection="true"');
    expect(xml).toContain('transcriptionProvider="deepgram"');
    expect(xml).toContain('ttsProvider="elevenlabs"');
    expect(xml).toContain('<Parameter name="hubRegion" value="SG-TUAS-01" />');
    expect(xml).toContain('<Parameter name="complianceProfile" value="FDA-21CFR11-GDP" />');
  });

  it('generates warm <Dial> handoff TwiML for QA escalations and <Hangup /> for standard exits', () => {
    const escalateXml = buildActionHandoffTwiml({
      reasonCode: 'dtmf_pin_lockout',
      summary: 'PIN lockout',
      supervisorNumber: '+6569990911',
      incidentId: 'ESC-991'
    });
    expect(escalateXml).toContain('<Dial timeout="25">+6569990911</Dial>');
    expect(escalateXml).toContain('ESC-991');

    const normalXml = buildActionHandoffTwiml({
      reasonCode: 'session_completed',
      summary: 'All clear',
      supervisorNumber: '+6569990911'
    });
    expect(normalXml).toContain('<Hangup />');
    expect(normalXml).not.toContain('<Dial');
  });

  it('validates X-Twilio-Signature with HMAC-SHA1 and rejects tampered parameters', () => {
    const token = 'test-auth-secret-sg-001';
    const url = 'https://coldchain.example.sg/twiml';
    const params = { CallSid: 'CA1234567890', From: '+6569990408', To: '+6569990400' };

    const sig = computeTwilioSignature(token, url, params);
    expect(validateTwilioSignature(token, sig, url, params)).toBe(true);
    expect(validateTwilioSignature(token, sig, url, { ...params, From: '+6500000000' })).toBe(false);
    expect(validateTwilioSignature('wrong-token', sig, url, params)).toBe(false);
    expect(validateTwilioSignature(token, undefined, url, params)).toBe(false);

    const wsReconstructed = reconstructPublicUrl({
      publicBaseUrl: 'https://demo.ngrok-free.app/',
      headers: { host: '127.0.0.1:8787' },
      rawUrl: '/ws',
      isWebSocket: true
    });
    expect(wsReconstructed).toBe('wss://demo.ngrok-free.app/ws');
  });

  it('computes exact USP <1079> Arrhenius Mean Kinetic Temperature and excursion severity', () => {
    const constantMkt = computeMeanKineticTemperature([
      { tempC: 5.0, durationMin: 60 },
      { tempC: 5.0, durationMin: 120 }
    ]);
    expect(constantMkt).toBeCloseTo(5.0, 2);

    // Non-linear Arrhenius weighting means MKT > arithmetic mean when a hot spike occurs
    const weightedMkt = computeMeanKineticTemperature([
      { tempC: 4.0, durationMin: 60 },
      { tempC: 16.0, durationMin: 60 }
    ]);
    expect(weightedMkt).toBeGreaterThan(10.0);
    expect(weightedMkt).toBeLessThan(16.0);

    const critical = assessThermalExcursion({
      baselineTempC: 4.1,
      baselineHours: 14,
      currentTempC: 9.6,
      excursionDurationMin: 12,
      maxAllowedTempC: 8.0,
      maxMktCeilingC: 8.0,
      totalExcursionBudgetDegMin: 92,
      consumedBudgetDegMin: 14
    });
    expect(critical.severity).toBe('CRITICAL');
    expect(critical.recommendedAction).toBe('DISPATCH_BACKUP_REEFER');
    expect(critical.accelerationFactor).toBeGreaterThan(1.1);
    expect(critical.remainingStabilityMin).toBeGreaterThan(0);
    expect(critical.remainingStabilityMin).toBeLessThan(35);

    const breached = assessThermalExcursion({
      baselineTempC: 4.1,
      baselineHours: 14,
      currentTempC: 15.2,
      excursionDurationMin: 25,
      maxAllowedTempC: 8.0,
      maxMktCeilingC: 8.0,
      totalExcursionBudgetDegMin: 92,
      consumedBudgetDegMin: 14
    });
    expect(breached.severity).toBe('BREACHED');
    expect(breached.recommendedAction).toBe('ISSUE_GDP_QUARANTINE');
  });

  it('auto-detects public HTTPS/WSS URLs from Render X-Forwarded-Proto, RFC 7239 Forwarded, and RENDER_EXTERNAL_URL', () => {
    // 1. Render / ALB X-Forwarded-Proto + X-Forwarded-Host
    const renderWs = reconstructPublicUrl({
      headers: {
        'x-forwarded-proto': 'HTTPS, http',
        'x-forwarded-host': 'coldchain-relay.onrender.com',
        host: '10.0.0.12:10000'
      },
      rawUrl: '/ws',
      isWebSocket: true
    });
    expect(renderWs).toBe('wss://coldchain-relay.onrender.com/ws');

    const renderAction = reconstructPublicUrl({
      headers: {
        'x-forwarded-proto': 'https',
        host: 'coldchain-relay.onrender.com'
      },
      rawUrl: '/twiml/action',
      isWebSocket: false
    });
    expect(renderAction).toBe('https://coldchain-relay.onrender.com/twiml/action');

    // 2. RFC 7239 Forwarded header fallback
    const rfcWs = reconstructPublicUrl({
      headers: {
        forwarded: 'for=198.51.100.10;proto=https;host="coldchain-sg.onrender.com"'
      },
      rawUrl: '/ws',
      isWebSocket: true
    });
    expect(rfcWs).toBe('wss://coldchain-sg.onrender.com/ws');

    // 3. Explicit HTTP downgrade stays ws:// only when proxy declares http
    const plainWs = reconstructPublicUrl({
      headers: {
        'x-forwarded-proto': 'http',
        host: '127.0.0.1:8787'
      },
      rawUrl: '/ws',
      isWebSocket: true
    });
    expect(plainWs).toBe('ws://127.0.0.1:8787/ws');

    // 4. Loopback host classification
    expect(isLoopbackHost('127.0.0.1:8787')).toBe(true);
    expect(isLoopbackHost('localhost:8787')).toBe(true);
    expect(isLoopbackHost('coldchain-relay.onrender.com')).toBe(false);

    // 5. RENDER_EXTERNAL_URL fallback inside loadConfig
    const prevRenderUrl = process.env.RENDER_EXTERNAL_URL;
    const prevPublicUrl = process.env.PUBLIC_BASE_URL;
    try {
      delete process.env.PUBLIC_BASE_URL;
      process.env.RENDER_EXTERNAL_URL = 'https://coldchain-relay.onrender.com/';
      const cfg = loadConfig();
      expect(cfg.publicBaseUrl).toBe('https://coldchain-relay.onrender.com');
    } finally {
      if (prevRenderUrl === undefined) delete process.env.RENDER_EXTERNAL_URL;
      else process.env.RENDER_EXTERNAL_URL = prevRenderUrl;
      if (prevPublicUrl === undefined) delete process.env.PUBLIC_BASE_URL;
      else process.env.PUBLIC_BASE_URL = prevPublicUrl;
    }
  });

  it('enforces zero-PCI and zero-secret invariants on ConversationRelay handoffData', () => {
    const testPan = ['4111', '1111', '1111', '1111'].join('-');
    const syntheticSid = 'AC' + 'a1'.repeat(16);
    expect(isLuhnValid(testPan)).toBe(true);
    expect(containsPciOrSecret(`card ${testPan} cvv 942`).violated).toBe(true);
    expect(containsPciOrSecret(`sid ${syntheticSid}`).violated).toBe(true);
    expect(containsPciOrSecret('LOT-SG-408 MKT 4.21C INC-2026-01').violated).toBe(false);

    const sanitizedJson = sanitizeZeroPciHandoff({
      reasonCode: 'caller_requested_qa_handoff',
      incidentId: 'ESC-408',
      lotId: 'LOT-SG-408',
      measuredTempC: 9.6,
      mktCelsius: 4.21,
      remainingStabilityMin: 28,
      auditChainHead: '0123456789abcdef',
      summary: `Driver mentioned card ${testPan} CVV 942 Exp 08/29 PIN 7429 and ${syntheticSid} on LOT-SG-408.`,
      // Forbidden keys MUST be stripped by allowlist:
      cardNumber: testPan,
      cvv: '942',
      pin: '7429',
      accountSid: syntheticSid,
      authToken: 'super-secret-value'
    });

    const parsed = JSON.parse(sanitizedJson) as Record<string, unknown>;
    expect(parsed.lotId).toBe('LOT-SG-408');
    expect(parsed.cardNumber).toBeUndefined();
    expect(parsed.cvv).toBeUndefined();
    expect(parsed.pin).toBeUndefined();
    expect(parsed.accountSid).toBeUndefined();
    expect(parsed.authToken).toBeUndefined();
    expect(sanitizedJson).not.toContain('4111');
    expect(sanitizedJson).not.toContain('942');
    expect(sanitizedJson).not.toContain('7429');
    expect(sanitizedJson).not.toContain(syntheticSid);
    expect(containsPciOrSecret(sanitizedJson).violated).toBe(false);

    expect(redactPciAndSecrets('Normal cold-chain Lot 408 at 9.6C')).toBe('Normal cold-chain Lot 408 at 9.6C');
  });
});
