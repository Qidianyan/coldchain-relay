export interface ShipmentLot {
  lot_id: string;
  product_name: string;
  cargo_value_usd: number;
  origin_hub: string;
  current_location: string;
  reefer_unit: string;
  driver_name: string;
  driver_phone: string;
  min_temp_c: number;
  max_temp_c: number;
  max_mkt_c: number;
  baseline_temp_c: number;
  baseline_hours: number;
  budget_deg_min: number;
  consumed_deg_min: number;
  current_temp_c: number;
  status: string;
  nearest_depot: string;
  backup_reefer_id: string;
  backup_eta_min: number;
  updated_at: string;
}

export interface IncidentRecord {
  incident_id: string;
  lot_id: string;
  call_sid: string;
  action: string;
  measured_temp_c: number;
  mkt_celsius: number;
  remaining_stability_min: number;
  operator_id: string;
  dtmf_verified: number;
  status: string;
  notes: string;
  created_at: string;
}

export interface AuditChainEntry {
  seq: number;
  event_id: string;
  timestamp: string;
  call_sid: string;
  lot_id: string;
  event_type: string;
  actor: string;
  payload_json: string;
  prev_hash: string;
  entry_hash: string;
}

export interface SmsOutboxEntry {
  sms_id: string;
  created_at: string;
  call_sid: string;
  to_number: string;
  from_number: string;
  body: string;
  delivery_mode: string;
  status: string;
  provider_sid: string;
}

export interface PendingCommitProposal {
  proposalId: string;
  lotId: string;
  action: string;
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

export interface ApiStateResponse {
  service: {
    name: string;
    region: string;
    llmProvider: string;
    enforceTwilioSignature: boolean;
    twilioSendLiveSms: boolean;
    complianceProfile: string;
    publicWsUrl?: string;
    publicTwimlUrl?: string;
  };
  lots: ShipmentLot[];
  incidents: IncidentRecord[];
  auditChain: AuditChainEntry[];
  auditVerification: {
    valid: boolean;
    totalEntries: number;
    headHash: string;
    brokenAtSeq: number | null;
  };
  smsOutbox: SmsOutboxEntry[];
  sessions: SessionSnapshot[];
  latencySummary: {
    ttftP50Ms: number;
    ttftP95Ms: number;
    bargeInP50Ms: number;
    bargeInP95Ms: number;
    totalTurns: number;
    totalInterrupts: number;
  };
  twimlPreview: string;
}
