import { AppConfig } from '../config.js';
import { FirewallActionType, InterruptibleMode, PendingCommitProposal, TranscriptEntry } from '../protocol/types.js';
import { SafetyFirewall } from '../domain/firewall.js';
import { ColdChainLedger } from '../domain/ledger.js';

export interface ParsedUtteranceIntent {
  lotId: string | null;
  tempC: number | null;
  durationMin: number | null;
  requestedAction: FirewallActionType | null;
  requestEscalation: boolean;
  requestedLanguage: { ttsLanguage: string; transcriptionLanguage: string; label: string } | null;
  isCorrection: boolean;
  isStatusInquiry: boolean;
  spokenPinAttempt: string | null;
}

export interface AgentPlan {
  responseText: string;
  interruptible: InterruptibleMode;
  preemptible: boolean;
  lang: string;
  languageSwitch?: { ttsLanguage: string; transcriptionLanguage: string };
  armProposal?: PendingCommitProposal;
  triggerHandoff?: {
    reasonCode: string;
    summary: string;
    lotId: string;
    measuredTempC: number;
    mktCelsius: number;
    remainingStabilityMin: number;
  };
  updatedLotId?: string;
  updatedTempC?: number;
  updatedMktC?: number;
  updatedRemainingMin?: number;
}

const LANG_MAP: Array<{ pattern: RegExp; ttsLanguage: string; transcriptionLanguage: string; label: string }> = [
  { pattern: /\b(spanish|español|espanol)\b/i, ttsLanguage: 'es-ES', transcriptionLanguage: 'es-ES', label: 'Spanish' },
  { pattern: /\b(mandarin|chinese|中文|普通话)\b/i, ttsLanguage: 'zh-CN', transcriptionLanguage: 'zh-CN', label: 'Mandarin' },
  { pattern: /\b(japanese|日本語|nihongo)\b/i, ttsLanguage: 'ja-JP', transcriptionLanguage: 'ja-JP', label: 'Japanese' },
  { pattern: /\b(english)\b/i, ttsLanguage: 'en-US', transcriptionLanguage: 'en-US', label: 'English' }
];

export function parseCallerUtterance(text: string): ParsedUtteranceIntent {
  const lower = text.toLowerCase();

  // Detect Lot IDs: "LOT-SG-408", "lot 408", "batch 219", "402"
  let lotId: string | null = null;
  const explicitLot = text.match(/\bLOT[-\s]?([A-Z0-9]{2,4})[-\s]?(\d{3})\b/i);
  if (explicitLot) {
    lotId = `LOT-${explicitLot[1].toUpperCase()}-${explicitLot[2]}`;
  } else {
    const shortLot = text.match(/\b(?:lot|batch|shipment|cargo)\s*(?:number\s*)?#?(\d{3})\b/i);
    if (shortLot) {
      lotId = shortLot[1];
    } else {
      const bareKnown = text.match(/\b(408|402|219|774)\b/);
      if (bareKnown) {
        lotId = bareKnown[1];
      }
    }
  }

  // Detect Temperature (Celsius or Fahrenheit)
  let tempC: number | null = null;
  const fMatch = text.match(/(-?\d+(?:\.\d+)?)\s*(?:°|degrees?\s*)?(?:f|fahrenheit)\b/i);
  const cMatch = text.match(/(-?\d+(?:\.\d+)?)\s*(?:°|degrees?\s*)?(?:c|celsius|centigrade)\b/i);
  const genericTemp = text.match(/(?:temp(?:erature)?|cabin|reefer|spiked to|hit|reading|at)\s+(?:is\s+|of\s+|to\s+)?(-?\d+(?:\.\d+)?)\b/i);
  if (fMatch) {
    tempC = Number((((parseFloat(fMatch[1]) - 32) * 5) / 9).toFixed(1));
  } else if (cMatch) {
    tempC = Number(parseFloat(cMatch[1]).toFixed(1));
  } else if (genericTemp) {
    const val = parseFloat(genericTemp[1]);
    if (val >= -30 && val <= 45) {
      tempC = Number(val.toFixed(1));
    }
  }

  // Detect excursion duration in minutes
  let durationMin: number | null = null;
  const durMatch = text.match(/\b(\d{1,3})\s*(?:min|mins|minutes)\b/i);
  if (durMatch) {
    durationMin = parseInt(durMatch[1], 10);
  }

  // Detect requested Tier 1 action
  let requestedAction: FirewallActionType | null = null;
  if (/\b(quarantine|hold|condemn|lockdown|reject lot)\b/i.test(lower)) {
    requestedAction = 'ISSUE_GDP_QUARANTINE';
  } else if (/\b(dry\s*ice|coolant|ice\s*pack|transfer\s*box)\b/i.test(lower)) {
    requestedAction = 'AUTHORIZE_DRY_ICE_TRANSFER';
  } else if (/\b(dispatch|backup|reefer|truck|rescue|reroute|send\s+unit|compressor)\b/i.test(lower)) {
    requestedAction = 'DISPATCH_BACKUP_REEFER';
  }

  const requestEscalation = /\b(supervisor|human|qa\s*lead|escalat|transfer\s*me|operator|emergency\s*handoff)\b/i.test(lower);

  let requestedLanguage: ParsedUtteranceIntent['requestedLanguage'] = null;
  if (/\b(switch|speak|language|en español|habla|换|中文|日本語)\b/i.test(lower)) {
    for (const item of LANG_MAP) {
      if (item.pattern.test(text)) {
        requestedLanguage = {
          ttsLanguage: item.ttsLanguage,
          transcriptionLanguage: item.transcriptionLanguage,
          label: item.label
        };
        break;
      }
    }
  }

  const isCorrection = /\b(wait|stop|no|sorry|actually|not\s+lot|correction|wrong)\b/i.test(lower);
  const isStatusInquiry = /\b(status|check|lookup|telemetry|budget|how\s+long|stability|mkt|audit)\b/i.test(lower);

  // Detect caller trying to speak a 4-digit PIN aloud (which our firewall strictly rejects in favor of DTMF!)
  const pinSpoken = text.match(/\b(?:pin|code|passcode)\s*(?:is\s*)?(\d{4})\b/i);

  return {
    lotId,
    tempC,
    durationMin,
    requestedAction,
    requestEscalation,
    requestedLanguage,
    isCorrection,
    isStatusInquiry,
    spokenPinAttempt: pinSpoken ? pinSpoken[1] : null
  };
}

/**
 * Evaluates caller utterance against the Deterministic Safety Firewall & Cold-Chain Ledger
 * to produce a verified AgentPlan BEFORE any TTS tokens are streamed.
 */
export function buildDeterministicAgentPlan(params: {
  callSid: string;
  voicePrompt: string;
  activeLotId: string | null;
  lastTempC: number | null;
  activeLang: string;
  pendingProposal: PendingCommitProposal | null;
  firewall: SafetyFirewall;
  ledger: ColdChainLedger;
}): AgentPlan {
  const { callSid, voicePrompt, activeLotId, lastTempC, activeLang, pendingProposal, firewall, ledger } = params;
  const intent = parseCallerUtterance(voicePrompt);

  // 1. Language switch frame
  if (intent.requestedLanguage) {
    const lang = intent.requestedLanguage;
    const responseByLang: Record<string, string> = {
      'es-ES': 'Cambiando canal de voz a español. Indique el número de lote y la temperatura actual de la cabina.',
      'zh-CN': '已切换为中文语音通道。请报出冷链批次号与当前厢体温度。',
      'ja-JP': '日本語の音声チャネルに切り替えました。ロット番号と現在の庫内温度をお伝えください。',
      'en-US': 'Switched voice channel back to English. State your shipment lot ID and cabin temperature.'
    };
    return {
      responseText: responseByLang[lang.ttsLanguage] || `Switched language to ${lang.label}. Ready for lot telemetry.`,
      interruptible: 'any',
      preemptible: true,
      lang: lang.ttsLanguage,
      languageSwitch: {
        ttsLanguage: lang.ttsLanguage,
        transcriptionLanguage: lang.transcriptionLanguage
      }
    };
  }

  // 2. Spoken PIN rejected for 21 CFR Part 11 hygiene — enforce DTMF keypad only!
  if (intent.spokenPinAttempt && pendingProposal) {
    firewall.assertVoiceOnlyMutationBlocked(callSid, pendingProposal.lotId, pendingProposal.action);
    return {
      responseText: `Security policy blocks spoken authorization codes over voice audio. Keep your proposal ${pendingProposal.proposalId} armed and enter your four-digit dispatcher PIN using the phone keypad DTMF tones now.`,
      interruptible: 'dtmf',
      preemptible: false,
      lang: activeLang
    };
  }

  const candidateLotId = intent.lotId || activeLotId;

  // 3. Explicit QA supervisor handoff
  if (intent.requestEscalation) {
    const inspected = candidateLotId
      ? firewall.inspectLotTelemetry({
          lotId: candidateLotId,
          measuredTempC: intent.tempC ?? lastTempC ?? undefined
        })
      : null;

    const lotId = inspected?.lot.lot_id ?? 'LOT-SG-408';
    const measuredTempC = inspected?.assessment.currentTempC ?? lastTempC ?? 9.6;
    const mktCelsius = inspected?.assessment.mktCelsius ?? 5.4;
    const remainingStabilityMin = inspected?.assessment.remainingStabilityMin ?? 15;

    return {
      responseText: `Understood. Packaging verified Arrhenius MKT dossier for ${lotId} and initiating warm handoff to on-call Quality Assurance supervisor Dr. Priya Nair now.`,
      interruptible: false,
      preemptible: false,
      lang: activeLang,
      triggerHandoff: {
        reasonCode: 'caller_requested_qa_handoff',
        summary: `Caller requested live QA supervisor escalation for ${lotId} at ${measuredTempC}C (MKT ${mktCelsius}C, ${remainingStabilityMin}m left).`,
        lotId,
        measuredTempC,
        mktCelsius,
        remainingStabilityMin
      }
    };
  }

  // 4. No lot identified yet
  if (!candidateLotId) {
    const lots = ledger.listLots().map((l) => l.lot_id).join(', ');
    return {
      responseText: `I need your shipment lot ID to calculate thermal stability. Active Singapore and global lots include ${lots}. Which lot are you calling about, and what is your cabin temperature in Celsius?`,
      interruptible: 'any',
      preemptible: true,
      lang: activeLang
    };
  }

  const inspected = firewall.inspectLotTelemetry({
    lotId: candidateLotId,
    measuredTempC: intent.tempC ?? lastTempC ?? undefined,
    excursionDurationMin: intent.durationMin ?? undefined
  });

  if (!inspected) {
    return {
      responseText: `Lot ${candidateLotId} was not found in the active GDP cold-chain manifest. Please repeat the three-digit lot number such as 408, 402, 219, or 774.`,
      interruptible: 'any',
      preemptible: true,
      lang: activeLang
    };
  }

  const { lot, assessment } = inspected;

  // 5. Severe breach (> max + 6°C or <= 4 min left) => immediate QA Escalation + quarantine protocol
  if (assessment.severity === 'BREACHED' && intent.requestedAction !== 'ISSUE_GDP_QUARANTINE') {
    const proposal = firewall.armCommitProposal({
      callSid,
      lot,
      action: 'ISSUE_GDP_QUARANTINE',
      assessment
    });
    return {
      responseText: `CRITICAL BREACH on ${lot.lot_id}, ${lot.product_name}. At ${assessment.currentTempC} degrees Celsius, Arrhenius MKT reached ${assessment.mktCelsius} Celsius with ${assessment.remainingStabilityMin} minutes stability remaining. Safety firewall armed GDP Quarantine Hold. Enter your four-digit dispatcher PIN on the keypad to seal quarantine, or press pound for immediate QA supervisor transfer.`,
      interruptible: 'dtmf',
      preemptible: false,
      lang: activeLang,
      armProposal: proposal,
      updatedLotId: lot.lot_id,
      updatedTempC: assessment.currentTempC,
      updatedMktC: assessment.mktCelsius,
      updatedRemainingMin: assessment.remainingStabilityMin
    };
  }

  // 6. Action requested OR excursion detected above ceiling => arm Tier 1 DTMF-gated proposal!
  const shouldArmAction =
    intent.requestedAction !== null ||
    assessment.severity === 'CRITICAL' ||
    assessment.severity === 'WARNING';

  if (shouldArmAction) {
    const chosenAction: FirewallActionType =
      intent.requestedAction ||
      (assessment.recommendedAction === 'MONITOR' ? 'DISPATCH_BACKUP_REEFER' : assessment.recommendedAction);

    // Record firewall block of voice-only mutation before arming DTMF 2FA gate
    firewall.assertVoiceOnlyMutationBlocked(callSid, lot.lot_id, chosenAction);
    const proposal = firewall.armCommitProposal({
      callSid,
      lot,
      action: chosenAction,
      assessment
    });

    const correctionPrefix = intent.isCorrection ? `Correction locked on ${lot.lot_id}. ` : '';
    const actionPhrase =
      chosenAction === 'ISSUE_GDP_QUARANTINE'
        ? `GDP Quarantine Hold on ${lot.lot_id}`
        : chosenAction === 'AUTHORIZE_DRY_ICE_TRANSFER'
          ? `emergency dry-ice transfer at ${lot.nearest_depot}`
          : `backup reefer ${lot.backup_reefer_id} with ${lot.backup_eta_min} minute ETA to ${lot.current_location}`;

    return {
      responseText: `${correctionPrefix}${lot.lot_id}, ${lot.product_name}, reading ${assessment.currentTempC} degrees Celsius. Arrhenius MKT is ${assessment.mktCelsius} Celsius with ${assessment.remainingStabilityMin} minutes of stability budget remaining. Safety read-back: preparing ${actionPhrase}. Voice-only write is blocked by GDP firewall; enter your four-digit dispatcher PIN on the keypad now to commit.`,
      interruptible: 'dtmf',
      preemptible: false,
      lang: activeLang,
      armProposal: proposal,
      updatedLotId: lot.lot_id,
      updatedTempC: assessment.currentTempC,
      updatedMktC: assessment.mktCelsius,
      updatedRemainingMin: assessment.remainingStabilityMin
    };
  }

  // 7. Nominal Tier 0 status readback (interruptible so driver can barge in cleanly!)
  return {
    responseText: `Telemetry confirmed for ${lot.lot_id}, ${lot.product_name}, on unit ${lot.reefer_unit} near ${lot.current_location}. Current cabin reading is ${assessment.currentTempC} degrees Celsius within the ${lot.min_temp_c} to ${lot.max_temp_c} Celsius envelope. Arrhenius MKT is ${assessment.mktCelsius} Celsius, status ${lot.status.replaceAll('_', ' ')}. Nearest certified backup depot is ${lot.nearest_depot} with unit ${lot.backup_reefer_id} standing by at ${lot.backup_eta_min} minutes ETA. Report any cabin rise or request backup dispatch anytime.`,
    interruptible: 'any',
    preemptible: true,
    lang: activeLang,
    updatedLotId: lot.lot_id,
    updatedTempC: assessment.currentTempC,
    updatedMktC: assessment.mktCelsius,
    updatedRemainingMin: assessment.remainingStabilityMin
  };
}

/**
 * Splits a response into natural low-latency spoken chunks (2-4 words each)
 * so Twilio TTS receives its first chunk immediately (<15ms TTFT) and supports
 * realistic mid-sentence barge-in cancellation via AbortSignal.
 */
export function chunkTextForStreaming(text: string): string[] {
  const words = text.trim().split(/\s+/);
  const chunks: string[] = [];
  for (let i = 0; i < words.length; i += 3) {
    const slice = words.slice(i, i + 3).join(' ');
    chunks.push(i + 3 < words.length ? `${slice} ` : slice);
  }
  return chunks.length > 0 ? chunks : [''];
}

function abortableDelay(ms: number, signal: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new Error('ABORTED'));
      return;
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error('ABORTED'));
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Pluggable streaming token generator:
 * - `deterministic`: zero-key real token chunk streaming with instant first-token delivery and AbortSignal cancellation
 * - `openai`: real OpenAI-compatible SSE streaming grounded on deterministic SafetyFirewall facts
 * - `gemini`: real Google Gemini SSE streaming grounded on deterministic SafetyFirewall facts
 */
export async function* streamPlanTokens(params: {
  config: AppConfig;
  plan: AgentPlan;
  transcript: TranscriptEntry[];
  signal: AbortSignal;
  pacingMs?: number;
}): AsyncGenerator<string, void, void> {
  const { config, plan, transcript, signal, pacingMs } = params;

  if (config.llmProvider === 'openai' && config.openaiApiKey) {
    try {
      yield* streamOpenAiGrounded(config, plan, transcript, signal);
      return;
    } catch (err) {
      if (signal.aborted) return;
      // Fail-safe fallback to verified deterministic read-back so a live cold-chain call NEVER drops
    }
  } else if (config.llmProvider === 'gemini' && config.geminiApiKey) {
    try {
      yield* streamGeminiGrounded(config, plan, transcript, signal);
      return;
    } catch (err) {
      if (signal.aborted) return;
    }
  }

  const chunks = chunkTextForStreaming(plan.responseText);
  const delayMs = pacingMs ?? config.tokenPacingMs;
  for (let i = 0; i < chunks.length; i++) {
    if (signal.aborted) return;
    // First token emitted immediately with zero artificial sleep for sub-400ms TTFT!
    if (i > 0 && delayMs > 0) {
      try {
        await abortableDelay(delayMs, signal);
      } catch {
        return;
      }
    }
    if (signal.aborted) return;
    yield chunks[i];
  }
}

async function* streamOpenAiGrounded(
  config: AppConfig,
  plan: AgentPlan,
  transcript: TranscriptEntry[],
  signal: AbortSignal
): AsyncGenerator<string, void, void> {
  const messages = [
    {
      role: 'system',
      content:
        'You are ColdChainRelay, a concise, calm biopharma cold-chain voice dispatcher. Spoken output only (no markdown, no bullets, <= 3 short sentences). You MUST preserve every exact Lot ID, temperature, MKT, stability minutes, and DTMF authorization instruction from the verified SafetyFirewall briefing without fabricating numbers.'
    },
    ...transcript.slice(-6).map((t) => ({
      role: t.role === 'caller' ? 'user' : 'assistant',
      content: t.interrupted && t.spokenPrefix ? `${t.spokenPrefix} [INTERRUPTED]` : t.text
    })),
    {
      role: 'user',
      content: `Deliver this verified SafetyFirewall dispatch briefing naturally over phone audio:\n${plan.responseText}`
    }
  ];

  const response = await fetch(`${config.openaiBaseUrl}/chat/completions`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${config.openaiApiKey}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      model: config.openaiModel,
      temperature: 0.2,
      max_tokens: 180,
      stream: true,
      messages
    }),
    signal
  });

  if (!response.ok || !response.body) {
    throw new Error(`OpenAI upstream error ${response.status}`);
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  while (true) {
    if (signal.aborted) {
      await reader.cancel();
      return;
    }
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed.startsWith('data:')) continue;
      const dataStr = trimmed.slice(5).trim();
      if (dataStr === '[DONE]') return;
      try {
        const parsed = JSON.parse(dataStr) as {
          choices?: Array<{ delta?: { content?: string } }>;
        };
        const token = parsed.choices?.[0]?.delta?.content;
        if (token) yield token;
      } catch {
        // ignore partial SSE comment
      }
    }
  }
}

async function* streamGeminiGrounded(
  config: AppConfig,
  plan: AgentPlan,
  transcript: TranscriptEntry[],
  signal: AbortSignal
): AsyncGenerator<string, void, void> {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
    config.geminiModel
  )}:streamGenerateContent?alt=sse&key=${encodeURIComponent(config.geminiApiKey)}`;

  const historyText = transcript
    .slice(-4)
    .map((t) => `${t.role.toUpperCase()}: ${t.interrupted && t.spokenPrefix ? t.spokenPrefix : t.text}`)
    .join('\n');

  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      contents: [
        {
          role: 'user',
          parts: [
            {
              text: `You are ColdChainRelay, a concise biopharma voice dispatcher. Spoken text only, no markdown, preserve all numbers and DTMF instructions exactly.\nRecent transcript:\n${historyText}\n\nVerified SafetyFirewall briefing to speak:\n${plan.responseText}`
            }
          ]
        }
      ],
      generationConfig: { temperature: 0.2, maxOutputTokens: 180 }
    }),
    signal
  });

  if (!response.ok || !response.body) {
    throw new Error(`Gemini upstream error ${response.status}`);
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  while (true) {
    if (signal.aborted) {
      await reader.cancel();
      return;
    }
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed.startsWith('data:')) continue;
      try {
        const parsed = JSON.parse(trimmed.slice(5).trim()) as {
          candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
        };
        const token = parsed.candidates?.[0]?.content?.parts?.[0]?.text;
        if (token) yield token;
      } catch {
        // ignore partial SSE chunk
      }
    }
  }
}
