import { AppConfig } from '../config.js';

export function escapeXml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

export interface TwimlBuildOptions {
  config: AppConfig;
  wsUrl: string;
  actionUrl: string;
  callerFrom?: string;
  hubRegion?: string;
}

/**
 * Generates standards-compliant Twilio TwiML <Connect action><ConversationRelay ...>
 * with explicit Deepgram STT, ElevenLabs TTS, DTMF detection, barge-in speech/dtmf
 * interruption, cold-chain acoustic hints, and custom <Parameter> context.
 */
export function buildConversationRelayTwiml(opts: TwimlBuildOptions): string {
  const { config, wsUrl, actionUrl, callerFrom = 'unknown', hubRegion = 'SG-TUAS-01' } = opts;
  const hints = [
    'ColdChainRelay',
    'LOT-SG-408',
    'LOT-SG-512',
    'LOT-I95-219',
    'LOT-NRT-774',
    'excursion',
    'reefer',
    'compressor',
    'quarantine',
    'dry ice',
    'Celsius',
    'insulin',
    'mRNA',
    'biologics',
    'Tuas',
    'Changi',
    'Jurong'
  ].join(',');

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<Response>',
    `  <Connect action="${escapeXml(actionUrl)}" method="POST">`,
    '    <ConversationRelay',
    `      url="${escapeXml(wsUrl)}"`,
    `      welcomeGreeting="${escapeXml(config.crWelcomeGreeting)}"`,
    '      welcomeGreetingInterruptible="any"',
    '      interruptible="any"',
    '      dtmfDetection="true"',
    `      transcriptionProvider="${escapeXml(config.crTranscriptionProvider)}"`,
    `      speechModel="${escapeXml(config.crSpeechModel)}"`,
    `      ttsProvider="${escapeXml(config.crTtsProvider)}"`,
    `      voice="${escapeXml(config.crTtsVoice)}"`,
    '      language="en-US"',
    `      hints="${escapeXml(hints)}"`,
    '    >',
    `      <Parameter name="hubRegion" value="${escapeXml(hubRegion)}" />`,
    `      <Parameter name="callerFrom" value="${escapeXml(callerFrom)}" />`,
    '      <Parameter name="complianceProfile" value="FDA-21CFR11-GDP" />',
    '    </ConversationRelay>',
    '  </Connect>',
    '</Response>'
  ].join('\n');
}

export interface HandoffActionOptions {
  reasonCode: string;
  summary: string;
  supervisorNumber: string;
  incidentId?: string;
}

/**
 * Generates follow-up TwiML returned from <Connect action="/twiml/action">
 * after ConversationRelay ends via { type: "end", handoffData }.
 */
export function buildActionHandoffTwiml(opts: HandoffActionOptions): string {
  const isEscalation =
    opts.reasonCode.includes('escalat') ||
    opts.reasonCode.includes('qa') ||
    opts.reasonCode.includes('lockout') ||
    opts.reasonCode.includes('critical');

  if (isEscalation) {
    const sayText = `Transferring you now to the on-call Biopharma Quality Assurance supervisor with full audit dossier ${opts.incidentId || ''}. Please hold.`.trim();
    return [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<Response>',
      `  <Say voice="Polly.Joanna-Neural">${escapeXml(sayText)}</Say>`,
      `  <Dial timeout="25">${escapeXml(opts.supervisorNumber)}</Dial>`,
      '</Response>'
    ].join('\n');
  }

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<Response>',
    `  <Say voice="Polly.Joanna-Neural">${escapeXml(opts.summary || 'Your dispatch confirmation has been logged. Goodbye.')}</Say>`,
    '  <Hangup />',
    '</Response>'
  ].join('\n');
}
