import path from 'node:path';
import { fileURLToPath } from 'node:url';

export type LlmProvider = 'deterministic' | 'openai' | 'gemini';

export interface AppConfig {
  port: number;
  host: string;
  publicBaseUrl: string;
  sqliteDbPath: string;
  llmProvider: LlmProvider;
  openaiApiKey: string;
  openaiBaseUrl: string;
  openaiModel: string;
  geminiApiKey: string;
  geminiModel: string;
  enforceTwilioSignature: boolean;
  twilioAccountSid: string;
  twilioAuthToken: string;
  twilioFromNumber: string;
  twilioQaSupervisorNumber: string;
  twilioSendLiveSms: boolean;
  crTranscriptionProvider: string;
  crSpeechModel: string;
  crTtsProvider: string;
  crTtsVoice: string;
  crWelcomeGreeting: string;
  tokenPacingMs: number;
  frontendDistDir: string;
}

const currentDir = path.dirname(fileURLToPath(import.meta.url));
const defaultDbPath = path.resolve(currentDir, '../data/coldchain.db');
const defaultFrontendDist = path.resolve(currentDir, '../../frontend/dist');

function parseBool(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined || value === '') return fallback;
  return ['1', 'true', 'yes', 'on'].includes(value.toLowerCase());
}

function parseProvider(raw: string | undefined): LlmProvider {
  if (raw === 'openai' || raw === 'gemini' || raw === 'deterministic') {
    return raw;
  }
  return 'deterministic';
}

export function loadConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  const env = process.env;
  const provider = parseProvider(overrides.llmProvider ?? env.LLM_PROVIDER);
  const effectiveProvider: LlmProvider =
    provider === 'openai' && !(overrides.openaiApiKey ?? env.OPENAI_API_KEY)
      ? 'deterministic'
      : provider === 'gemini' && !(overrides.geminiApiKey ?? env.GEMINI_API_KEY)
        ? 'deterministic'
        : provider;

  return {
    port: overrides.port ?? Number(env.PORT || 8787),
    host: overrides.host ?? env.HOST ?? '127.0.0.1',
    publicBaseUrl: (overrides.publicBaseUrl ?? env.PUBLIC_BASE_URL ?? env.RENDER_EXTERNAL_URL ?? '')
      .trim()
      .replace(/\/+$/, ''),
    sqliteDbPath: overrides.sqliteDbPath ?? env.SQLITE_DB_PATH ?? defaultDbPath,
    llmProvider: effectiveProvider,
    openaiApiKey: overrides.openaiApiKey ?? env.OPENAI_API_KEY ?? '',
    openaiBaseUrl: (overrides.openaiBaseUrl ?? env.OPENAI_BASE_URL ?? 'https://api.openai.com/v1').replace(/\/+$/, ''),
    openaiModel: overrides.openaiModel ?? env.OPENAI_MODEL ?? 'gpt-4o-mini',
    geminiApiKey: overrides.geminiApiKey ?? env.GEMINI_API_KEY ?? '',
    geminiModel: overrides.geminiModel ?? env.GEMINI_MODEL ?? 'gemini-2.0-flash',
    enforceTwilioSignature: overrides.enforceTwilioSignature ?? parseBool(env.ENFORCE_TWILIO_SIGNATURE, false),
    twilioAccountSid: overrides.twilioAccountSid ?? env.TWILIO_ACCOUNT_SID ?? '',
    twilioAuthToken: overrides.twilioAuthToken ?? env.TWILIO_AUTH_TOKEN ?? '',
    twilioFromNumber: overrides.twilioFromNumber ?? env.TWILIO_FROM_NUMBER ?? '+6569990400',
    twilioQaSupervisorNumber: overrides.twilioQaSupervisorNumber ?? env.TWILIO_QA_SUPERVISOR_NUMBER ?? '+6569990911',
    twilioSendLiveSms: overrides.twilioSendLiveSms ?? parseBool(env.TWILIO_SEND_LIVE_SMS, false),
    crTranscriptionProvider: overrides.crTranscriptionProvider ?? env.CR_TRANSCRIPTION_PROVIDER ?? 'deepgram',
    crSpeechModel: overrides.crSpeechModel ?? env.CR_SPEECH_MODEL ?? 'nova-2-general',
    crTtsProvider: overrides.crTtsProvider ?? env.CR_TTS_PROVIDER ?? 'elevenlabs',
    crTtsVoice: overrides.crTtsVoice ?? env.CR_TTS_VOICE ?? 'EXAVITQu4vr4xnSDxMaL',
    crWelcomeGreeting:
      overrides.crWelcomeGreeting ??
      env.CR_WELCOME_GREETING ??
      'ColdChainRelay Singapore Dispatch. State your shipment lot ID and cabin temperature, or press pound for QA escalation.',
    tokenPacingMs: overrides.tokenPacingMs ?? Number(env.TOKEN_PACING_MS ?? 24),
    frontendDistDir: overrides.frontendDistDir ?? defaultFrontendDist
  };
}
