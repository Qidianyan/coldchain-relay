/**
 * Exact Twilio ConversationRelay bidirectional WebSocket JSON protocol types.
 * Spec reference: https://www.twilio.com/docs/voice/twiml/connect/conversationrelay
 */

export interface SetupInboundMessage {
  type: 'setup';
  sessionId: string;
  accountSid?: string;
  callSid: string;
  parentCallSid?: string;
  from: string;
  to: string;
  forwardedFrom?: string;
  callerName?: string;
  direction?: 'inbound' | 'outbound-api' | 'outbound-dial' | string;
  callType?: string;
  callStatus?: string;
  customParameters?: Record<string, string>;
}

export interface PromptInboundMessage {
  type: 'prompt';
  voicePrompt: string;
  lang?: string;
  last?: boolean;
}

export interface InterruptInboundMessage {
  type: 'interrupt';
  utteranceUntilInterrupt?: string;
  durationUntilInterruptMs?: number;
  interruptType?: 'SPEECH' | 'DTMF' | string;
}

export interface DtmfInboundMessage {
  type: 'dtmf';
  digit: string;
}

export interface ErrorInboundMessage {
  type: 'error';
  code?: number;
  description: string;
}

export type ConversationRelayInboundMessage =
  | SetupInboundMessage
  | PromptInboundMessage
  | InterruptInboundMessage
  | DtmfInboundMessage
  | ErrorInboundMessage;

export type InterruptibleMode = boolean | 'any' | 'speech' | 'dtmf' | 'none';

export interface TextOutboundMessage {
  type: 'text';
  token: string;
  last: boolean;
  interruptible?: InterruptibleMode;
  preemptible?: boolean;
  lang?: string;
}

export interface PlayOutboundMessage {
  type: 'play';
  source: string;
  loop?: number;
  preemptible?: boolean;
  interruptible?: InterruptibleMode;
}

export interface SendDigitsOutboundMessage {
  type: 'sendDigits';
  digits: string;
}

export interface LanguageOutboundMessage {
  type: 'language';
  ttsLanguage?: string;
  transcriptionLanguage?: string;
}

export interface EndOutboundMessage {
  type: 'end';
  /** Must be a serialized string (JSON.stringify); NEVER include PCI data. */
  handoffData?: string;
}

export type ConversationRelayOutboundMessage =
  | TextOutboundMessage
  | PlayOutboundMessage
  | SendDigitsOutboundMessage
  | LanguageOutboundMessage
  | EndOutboundMessage;

export interface WireFrameRecord {
  id: string;
  timestamp: string;
  epochMs: number;
  sessionId: string;
  callSid: string;
  direction: 'inbound' | 'outbound' | 'firewall';
  frameType: string;
  payload: unknown;
}

export interface LatencySample {
  turnId: string;
  sessionId: string;
  timestamp: string;
  kind: 'ttft' | 'barge_in_cancel' | 'tool_commit' | 'dtmf_verify';
  durationMs: number;
  slaTargetMs: number;
  withinSla: boolean;
  detail?: string;
}

export type FirewallActionType =
  | 'DISPATCH_BACKUP_REEFER'
  | 'ISSUE_GDP_QUARANTINE'
  | 'AUTHORIZE_DRY_ICE_TRANSFER';

export interface PendingCommitProposal {
  proposalId: string;
  lotId: string;
  action: FirewallActionType;
  measuredTempC: number;
  mktCelsius: number;
  remainingStabilityMin: number;
  targetDepot: string;
  backupUnitId: string;
  etaMinutes: number;
  summary: string;
  requiredPinDigits: number;
  failedAttempts: number;
  maxAttempts: number;
  createdAt: string;
}

export interface TranscriptEntry {
  id: string;
  turnId: string;
  role: 'caller' | 'agent' | 'system';
  text: string;
  timestamp: string;
  interrupted?: boolean;
  spokenPrefix?: string;
  unsentSuffix?: string;
  durationUntilInterruptMs?: number;
  lang?: string;
  interruptible?: InterruptibleMode;
}

export interface SessionSnapshot {
  sessionId: string;
  callSid: string;
  from: string;
  to: string;
  callerName: string;
  status: 'active' | 'escalated' | 'completed';
  activeLang: string;
  activeLotId: string | null;
  lastMeasuredTempC: number | null;
  lastMktCelsius: number | null;
  remainingStabilityMin: number | null;
  dtmfBufferLength: number;
  pendingProposal: PendingCommitProposal | null;
  transcript: TranscriptEntry[];
  interruptionCount: number;
  signatureVerified: boolean;
  llmProvider: string;
  startedAt: string;
  endedAt: string | null;
}

export type MonitorEvent =
  | { event: 'frame'; data: WireFrameRecord }
  | { event: 'latency'; data: LatencySample }
  | { event: 'session'; data: SessionSnapshot }
  | { event: 'ledger_updated'; data: { reason: string; timestamp: string } };
