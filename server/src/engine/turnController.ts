import crypto from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { AppConfig } from '../config.js';
import { ColdChainLedger } from '../domain/ledger.js';
import { SafetyFirewall } from '../domain/firewall.js';
import {
  ConversationRelayInboundMessage,
  ConversationRelayOutboundMessage,
  InterruptibleMode,
  LatencySample,
  MonitorEvent,
  PendingCommitProposal,
  SessionSnapshot,
  TranscriptEntry,
  WireFrameRecord
} from '../protocol/types.js';
import { buildDeterministicAgentPlan, streamPlanTokens } from './llmAdapter.js';
import { SmsDispatcher } from './smsDispatcher.js';
import { sanitizeZeroPciHandoff } from '../protocol/pciGuard.js';

export interface ActiveTurnState {
  turnId: string;
  abortController: AbortController;
  plannedText: string;
  sentText: string;
  transcriptEntryId: string;
  startedAtMs: number;
  firstTokenEmitted: boolean;
  interruptible: InterruptibleMode;
}

export class RelayRuntimeHub {
  public readonly config: AppConfig;
  public readonly ledger: ColdChainLedger;
  public readonly firewall: SafetyFirewall;
  public readonly smsDispatcher: SmsDispatcher;

  private readonly sessions = new Map<string, SessionSnapshot>();
  private readonly wireFrames: WireFrameRecord[] = [];
  private readonly latencySamples: LatencySample[] = [];
  private readonly monitorListeners = new Set<(event: MonitorEvent) => void>();

  constructor(config: AppConfig, ledger: ColdChainLedger) {
    this.config = config;
    this.ledger = ledger;
    this.firewall = new SafetyFirewall(ledger);
    this.smsDispatcher = new SmsDispatcher(config, ledger);
  }

  public subscribeMonitor(listener: (event: MonitorEvent) => void): () => void {
    this.monitorListeners.add(listener);
    return () => this.monitorListeners.delete(listener);
  }

  public emitMonitor(event: MonitorEvent): void {
    for (const listener of this.monitorListeners) {
      try {
        listener(event);
      } catch {
        // isolate failing subscriber
      }
    }
  }

  public recordFrame(params: {
    sessionId: string;
    callSid: string;
    direction: 'inbound' | 'outbound' | 'firewall';
    frameType: string;
    payload: unknown;
  }): WireFrameRecord {
    const rec: WireFrameRecord = {
      id: `FRM-${crypto.randomBytes(4).toString('hex')}`,
      timestamp: new Date().toISOString(),
      epochMs: Date.now(),
      sessionId: params.sessionId,
      callSid: params.callSid,
      direction: params.direction,
      frameType: params.frameType,
      payload: params.payload
    };
    this.wireFrames.push(rec);
    if (this.wireFrames.length > 250) {
      this.wireFrames.splice(0, this.wireFrames.length - 250);
    }
    this.emitMonitor({ event: 'frame', data: rec });
    return rec;
  }

  public recordLatency(sample: LatencySample): void {
    this.latencySamples.push(sample);
    if (this.latencySamples.length > 200) {
      this.latencySamples.splice(0, this.latencySamples.length - 200);
    }
    this.emitMonitor({ event: 'latency', data: sample });
  }

  public upsertSession(snapshot: SessionSnapshot): void {
    this.sessions.set(snapshot.sessionId, structuredClone(snapshot));
    this.emitMonitor({ event: 'session', data: structuredClone(snapshot) });
  }

  public notifyLedgerUpdated(reason: string): void {
    this.emitMonitor({
      event: 'ledger_updated',
      data: { reason, timestamp: new Date().toISOString() }
    });
  }

  public getRecentFrames(limit = 80): WireFrameRecord[] {
    return this.wireFrames.slice(-limit);
  }

  public getRecentLatencies(limit = 80): LatencySample[] {
    return this.latencySamples.slice(-limit);
  }

  public getSessions(): SessionSnapshot[] {
    return Array.from(this.sessions.values()).sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  }

  public computeLatencySummary(): {
    ttftP50Ms: number;
    ttftP95Ms: number;
    bargeInP50Ms: number;
    bargeInP95Ms: number;
    totalTurns: number;
    totalInterrupts: number;
  } {
    const ttfts = this.latencySamples.filter((s) => s.kind === 'ttft').map((s) => s.durationMs);
    const cancels = this.latencySamples.filter((s) => s.kind === 'barge_in_cancel').map((s) => s.durationMs);
    return {
      ttftP50Ms: percentile(ttfts, 50),
      ttftP95Ms: percentile(ttfts, 95),
      bargeInP50Ms: percentile(cancels, 50),
      bargeInP95Ms: percentile(cancels, 95),
      totalTurns: ttfts.length,
      totalInterrupts: cancels.length
    };
  }

  public resetTelemetry(): void {
    this.sessions.clear();
    this.wireFrames.length = 0;
    this.latencySamples.length = 0;
  }
}

function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return Number(sorted[idx].toFixed(2));
}

export type OutboundSender = (msg: ConversationRelayOutboundMessage) => void;

/**
 * Full-Duplex Twilio ConversationRelay Session TurnController.
 * One instance per active WebSocket connection.
 */
export class ConversationTurnController {
  private readonly hub: RelayRuntimeHub;
  private readonly sendRaw: OutboundSender;
  private readonly signatureVerified: boolean;

  private session: SessionSnapshot;
  private activeTurn: ActiveTurnState | null = null;
  private dtmfDigitsBuffer = '';
  private customPacingMs: number | undefined;
  private closed = false;

  constructor(params: {
    hub: RelayRuntimeHub;
    send: OutboundSender;
    signatureVerified: boolean;
  }) {
    this.hub = params.hub;
    this.sendRaw = params.send;
    this.signatureVerified = params.signatureVerified;

    const initialId = `VX-PENDING-${crypto.randomBytes(4).toString('hex')}`;
    this.session = {
      sessionId: initialId,
      callSid: `CA-PENDING-${crypto.randomBytes(4).toString('hex')}`,
      from: 'unknown',
      to: this.hub.config.twilioFromNumber,
      callerName: 'Unidentified Caller',
      status: 'active',
      activeLang: 'en-US',
      activeLotId: null,
      lastMeasuredTempC: null,
      lastMktCelsius: null,
      remainingStabilityMin: null,
      dtmfBufferLength: 0,
      pendingProposal: null,
      transcript: [],
      interruptionCount: 0,
      signatureVerified: this.signatureVerified,
      llmProvider: this.hub.config.llmProvider,
      startedAt: new Date().toISOString(),
      endedAt: null
    };
  }

  public getSnapshot(): SessionSnapshot {
    return structuredClone(this.session);
  }

  public dispose(): void {
    this.closed = true;
    if (this.activeTurn) {
      this.activeTurn.abortController.abort('socket_closed');
      this.activeTurn = null;
    }
    if (this.session.status === 'active') {
      this.session.status = 'completed';
      this.session.endedAt = new Date().toISOString();
      this.hub.upsertSession(this.session);
    }
  }

  public async handleInbound(msg: ConversationRelayInboundMessage): Promise<void> {
    if (this.closed) return;

    this.hub.recordFrame({
      sessionId: msg.type === 'setup' ? msg.sessionId : this.session.sessionId,
      callSid: msg.type === 'setup' ? msg.callSid : this.session.callSid,
      direction: 'inbound',
      frameType: msg.type,
      payload: msg
    });

    switch (msg.type) {
      case 'setup':
        this.handleSetup(msg);
        break;
      case 'prompt':
        await this.handlePrompt(msg);
        break;
      case 'interrupt':
        this.handleInterrupt(msg);
        break;
      case 'dtmf':
        await this.handleDtmf(msg.digit);
        break;
      case 'error':
        this.handleError(msg);
        break;
    }
  }

  private emitOutbound(msg: ConversationRelayOutboundMessage): void {
    if (this.closed) return;
    this.hub.recordFrame({
      sessionId: this.session.sessionId,
      callSid: this.session.callSid,
      direction: 'outbound',
      frameType: msg.type,
      payload: msg
    });
    this.sendRaw(msg);
  }

  private handleSetup(msg: Extract<ConversationRelayInboundMessage, { type: 'setup' }>): void {
    this.session.sessionId = msg.sessionId || this.session.sessionId;
    this.session.callSid = msg.callSid || this.session.callSid;
    this.session.from = msg.from || this.session.from;
    this.session.to = msg.to || this.session.to;
    this.session.callerName = msg.callerName || msg.customParameters?.driverName || 'Field Caller';

    if (msg.customParameters?.pacingMs !== undefined) {
      const parsed = Number(msg.customParameters.pacingMs);
      if (!Number.isNaN(parsed) && parsed >= 0 && parsed <= 500) {
        this.customPacingMs = parsed;
      }
    }

    // Pre-hydrate lot context if caller phone matches a known active shipment driver!
    const matchedLot = this.hub.ledger
      .listLots()
      .find((l) => l.driver_phone.replace(/\s+/g, '') === this.session.from.replace(/\s+/g, ''));

    if (matchedLot) {
      this.session.activeLotId = matchedLot.lot_id;
      this.session.callerName = matchedLot.driver_name;
    }

    this.session.transcript.push({
      id: `TR-${crypto.randomBytes(3).toString('hex')}`,
      turnId: 'SETUP',
      role: 'system',
      text: matchedLot
        ? `Session established (${this.session.callSid}). Caller matched to ${matchedLot.driver_name} on ${matchedLot.reefer_unit} (${matchedLot.lot_id}).`
        : `Session established (${this.session.callSid}) from ${this.session.from}.`,
      timestamp: new Date().toISOString()
    });

    this.hub.ledger.recordAuditEvent({
      callSid: this.session.callSid,
      lotId: matchedLot?.lot_id ?? 'UNASSIGNED',
      eventType: 'CALL_SESSION_ESTABLISHED',
      actor: this.session.from,
      payload: {
        sessionId: this.session.sessionId,
        signatureVerified: this.signatureVerified,
        matchedLot: matchedLot?.lot_id ?? null
      }
    });

    this.hub.upsertSession(this.session);
  }

  private handleInterrupt(msg: Extract<ConversationRelayInboundMessage, { type: 'interrupt' }>): void {
    const t0 = performance.now();
    this.session.interruptionCount += 1;

    let cancelledTurnId = 'IDLE';
    let reconciledPrefix = (msg.utteranceUntilInterrupt ?? '').trim();

    if (this.activeTurn) {
      cancelledTurnId = this.activeTurn.turnId;
      this.activeTurn.abortController.abort('caller_barge_in');

      const entry = this.session.transcript.find((t) => t.id === this.activeTurn!.transcriptEntryId);
      const effectivePrefix = reconciledPrefix || this.activeTurn.sentText.trim();
      const planned = this.activeTurn.plannedText.trim();
      const unsentSuffix =
        effectivePrefix && planned.startsWith(effectivePrefix)
          ? planned.slice(effectivePrefix.length).trim()
          : planned;

      if (entry) {
        entry.interrupted = true;
        entry.spokenPrefix = effectivePrefix;
        entry.unsentSuffix = unsentSuffix;
        entry.durationUntilInterruptMs = msg.durationUntilInterruptMs;
        entry.text = effectivePrefix
          ? `${effectivePrefix} — [BARGE-IN @ ${msg.durationUntilInterruptMs ?? 0}ms]`
          : `[INTERRUPTED BEFORE AUDIO @ ${msg.durationUntilInterruptMs ?? 0}ms]`;
      }

      reconciledPrefix = effectivePrefix;
      this.activeTurn = null;
    }

    const cancelMs = Number((performance.now() - t0).toFixed(3));
    this.hub.recordLatency({
      turnId: cancelledTurnId,
      sessionId: this.session.sessionId,
      timestamp: new Date().toISOString(),
      kind: 'barge_in_cancel',
      durationMs: cancelMs,
      slaTargetMs: 50,
      withinSla: cancelMs <= 50,
      detail: `Reconciled ${reconciledPrefix.length} spoken chars (${msg.durationUntilInterruptMs ?? 0}ms audio)`
    });

    this.hub.recordFrame({
      sessionId: this.session.sessionId,
      callSid: this.session.callSid,
      direction: 'firewall',
      frameType: 'barge_in_reconciled',
      payload: {
        cancelledTurnId,
        cancelLatencyMs: cancelMs,
        durationUntilInterruptMs: msg.durationUntilInterruptMs ?? null,
        utteranceUntilInterrupt: reconciledPrefix
      }
    });

    this.hub.upsertSession(this.session);
  }

  private async handlePrompt(msg: Extract<ConversationRelayInboundMessage, { type: 'prompt' }>): Promise<void> {
    if (msg.last === false) return; // wait for finalized caller utterance
    const promptText = (msg.voicePrompt || '').trim();
    if (!promptText) return;

    const turnStartMs = performance.now();
    const turnId = `TURN-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;

    // Cancel any residual stream cleanly before starting the new turn
    if (this.activeTurn) {
      this.activeTurn.abortController.abort('superseded_by_new_prompt');
      this.activeTurn = null;
    }

    this.session.transcript.push({
      id: `TR-${crypto.randomBytes(3).toString('hex')}`,
      turnId,
      role: 'caller',
      text: promptText,
      timestamp: new Date().toISOString(),
      lang: msg.lang || this.session.activeLang
    });

    const plan = buildDeterministicAgentPlan({
      callSid: this.session.callSid,
      voicePrompt: promptText,
      activeLotId: this.session.activeLotId,
      lastTempC: this.session.lastMeasuredTempC,
      activeLang: this.session.activeLang,
      pendingProposal: this.session.pendingProposal,
      firewall: this.hub.firewall,
      ledger: this.hub.ledger
    });

    if (plan.updatedLotId) this.session.activeLotId = plan.updatedLotId;
    if (plan.updatedTempC !== undefined) this.session.lastMeasuredTempC = plan.updatedTempC;
    if (plan.updatedMktC !== undefined) this.session.lastMktCelsius = plan.updatedMktC;
    if (plan.updatedRemainingMin !== undefined) this.session.remainingStabilityMin = plan.updatedRemainingMin;

    if (plan.armProposal) {
      this.session.pendingProposal = plan.armProposal;
      this.dtmfDigitsBuffer = '';
      this.session.dtmfBufferLength = 0;
      this.hub.recordFrame({
        sessionId: this.session.sessionId,
        callSid: this.session.callSid,
        direction: 'firewall',
        frameType: 'proposal_armed',
        payload: plan.armProposal
      });
      this.hub.notifyLedgerUpdated('proposal_armed');
    }

    if (plan.languageSwitch) {
      this.session.activeLang = plan.languageSwitch.ttsLanguage;
      this.emitOutbound({
        type: 'language',
        ttsLanguage: plan.languageSwitch.ttsLanguage,
        transcriptionLanguage: plan.languageSwitch.transcriptionLanguage
      });
    }

    await this.streamResponseTurn({
      turnId,
      turnStartMs,
      plan
    });

    if (plan.triggerHandoff && !this.closed) {
      await this.executeQaHandoff(plan.triggerHandoff);
    }
  }

  private async handleDtmf(rawDigit: string): Promise<void> {
    const digit = (rawDigit || '').trim();
    if (!digit) return;

    // Barge-in stop: if the caller starts entering DTMF digits while TTS is speaking, halt current playback cleanly
    if (this.activeTurn && this.activeTurn.interruptible !== false && this.activeTurn.interruptible !== 'none') {
      this.activeTurn.abortController.abort('dtmf_barge_in');
      this.activeTurn = null;
    }

    // Immediate QA Escalation via "#" when not mid-PIN (or explicit press #)
    if (digit === '#') {
      const lotId = this.session.activeLotId || this.session.pendingProposal?.lotId || 'LOT-SG-408';
      const inspected = this.hub.firewall.inspectLotTelemetry({
        lotId,
        measuredTempC: this.session.lastMeasuredTempC ?? undefined
      });
      await this.executeQaHandoff({
        reasonCode: 'dtmf_pound_qa_escalation',
        summary: `Caller pressed # for immediate QA supervisor transfer on ${lotId}.`,
        lotId,
        measuredTempC: inspected?.assessment.currentTempC ?? 9.6,
        mktCelsius: inspected?.assessment.mktCelsius ?? 5.2,
        remainingStabilityMin: inspected?.assessment.remainingStabilityMin ?? 15
      });
      return;
    }

    // "*" clears current DTMF PIN buffer
    if (digit === '*') {
      this.dtmfDigitsBuffer = '';
      this.session.dtmfBufferLength = 0;
      this.hub.upsertSession(this.session);
      await this.streamShortSystemReply(
        'Keypad buffer cleared. Enter your four-digit dispatcher PIN now.',
        'dtmf'
      );
      return;
    }

    if (!/^[0-9]$/.test(digit)) return;

    if (!this.session.pendingProposal) {
      await this.streamShortSystemReply(
        'No dispatch action is currently armed for keypad confirmation. State your lot ID and emergency action first, or press pound for a QA supervisor.',
        'any'
      );
      return;
    }

    this.dtmfDigitsBuffer += digit;
    this.session.dtmfBufferLength = this.dtmfDigitsBuffer.length;
    this.hub.upsertSession(this.session);

    if (this.dtmfDigitsBuffer.length < this.session.pendingProposal.requiredPinDigits) {
      return; // wait for all 4 digits
    }

    const t0 = performance.now();
    const enteredPin = this.dtmfDigitsBuffer;
    this.dtmfDigitsBuffer = '';
    this.session.dtmfBufferLength = 0;

    const result = this.hub.firewall.verifyAndCommitDtmf({
      callSid: this.session.callSid,
      proposal: this.session.pendingProposal,
      pin: enteredPin
    });

    const verifyMs = Number((performance.now() - t0).toFixed(2));
    this.hub.recordLatency({
      turnId: `DTMF-${Date.now().toString(36).toUpperCase()}`,
      sessionId: this.session.sessionId,
      timestamp: new Date().toISOString(),
      kind: result.status === 'COMMITTED' ? 'tool_commit' : 'dtmf_verify',
      durationMs: verifyMs,
      slaTargetMs: 100,
      withinSla: verifyMs <= 100,
      detail: result.status
    });

    this.hub.recordFrame({
      sessionId: this.session.sessionId,
      callSid: this.session.callSid,
      direction: 'firewall',
      frameType: `dtmf_${result.status.toLowerCase()}`,
      payload: {
        status: result.status,
        lotId: this.session.pendingProposal.lotId,
        incidentId: result.incident?.incident_id ?? null,
        auditHashPrefix: result.auditHash?.slice(0, 16) ?? null,
        verifyMs
      }
    });

    if (result.status === 'COMMITTED' && result.incident && result.lot && result.operator) {
      const committedProposal = this.session.pendingProposal;
      this.session.pendingProposal = null;
      this.hub.notifyLedgerUpdated('dtmf_action_committed');

      const smsBody = `[ColdChainRelay SG] CONFIRMED ${result.incident.incident_id}: ${committedProposal.action} on ${result.lot.lot_id} (${committedProposal.measuredTempC}C, MKT ${committedProposal.mktCelsius}C). Unit ${result.lot.backup_reefer_id} ETA ${result.lot.backup_eta_min}m -> ${result.lot.nearest_depot}. Auth: ${result.operator.operator_id}. Audit: ${result.auditHash?.slice(0, 12)}.`;

      const smsReceipt = await this.hub.smsDispatcher.dispatchReceipt({
        callSid: this.session.callSid,
        toNumber: this.session.from !== 'unknown' ? this.session.from : result.lot.driver_phone,
        body: smsBody
      });

      this.hub.recordFrame({
        sessionId: this.session.sessionId,
        callSid: this.session.callSid,
        direction: 'firewall',
        frameType: 'sms_receipt_dispatched',
        payload: {
          smsId: smsReceipt.sms_id,
          deliveryMode: smsReceipt.delivery_mode,
          toNumber: smsReceipt.to_number,
          status: smsReceipt.status
        }
      });
      this.hub.notifyLedgerUpdated('sms_dispatched');

      await this.streamShortSystemReply(
        `Authorization verified for ${result.operator.name}. ${committedProposal.summary} is now committed to the GDP ledger under incident ${result.incident.incident_id}, hash ${result.auditHash?.slice(0, 8)}. An SMS dispatch receipt has been sent to your phone. State another lot or hang up when ready.`,
        'any'
      );
      return;
    }

    if (result.status === 'LOCKED_OUT_ESCALATE') {
      const lockedProposal = this.session.pendingProposal;
      this.session.pendingProposal = null;
      this.hub.notifyLedgerUpdated('dtmf_lockout');
      await this.streamShortSystemReply(result.policyMessage, false);
      await this.executeQaHandoff({
        reasonCode: 'dtmf_pin_lockout',
        summary: `3 failed DTMF PIN attempts on ${lockedProposal.lotId} proposal ${lockedProposal.proposalId}.`,
        lotId: lockedProposal.lotId,
        measuredTempC: lockedProposal.measuredTempC,
        mktCelsius: lockedProposal.mktCelsius,
        remainingStabilityMin: lockedProposal.remainingStabilityMin
      });
      return;
    }

    this.hub.notifyLedgerUpdated('dtmf_pin_rejected');
    await this.streamShortSystemReply(result.policyMessage, 'dtmf');
  }

  private handleError(msg: Extract<ConversationRelayInboundMessage, { type: 'error' }>): void {
    this.hub.ledger.recordAuditEvent({
      callSid: this.session.callSid,
      lotId: this.session.activeLotId ?? 'UNASSIGNED',
      eventType: 'CONVERSATION_RELAY_ERROR',
      actor: 'TWILIO_RELAY',
      payload: { code: msg.code ?? null, description: msg.description }
    });
    this.session.transcript.push({
      id: `TR-${crypto.randomBytes(3).toString('hex')}`,
      turnId: 'ERROR',
      role: 'system',
      text: `Twilio ConversationRelay error (${msg.code ?? 'n/a'}): ${msg.description}`,
      timestamp: new Date().toISOString()
    });
    this.hub.upsertSession(this.session);
  }

  private async executeQaHandoff(params: {
    reasonCode: string;
    summary: string;
    lotId: string;
    measuredTempC: number;
    mktCelsius: number;
    remainingStabilityMin: number;
  }): Promise<void> {
    const escalation = this.hub.ledger.recordEscalationIncident({
      callSid: this.session.callSid,
      lotId: params.lotId,
      reasonCode: params.reasonCode,
      measuredTempC: params.measuredTempC,
      mktCelsius: params.mktCelsius,
      remainingStabilityMin: params.remainingStabilityMin,
      notes: params.summary
    });

    const chain = this.hub.ledger.verifyAuditChain();

    // Twilio spec: handoffData MUST be a serialized string and contain ZERO PCI data.
    const handoffPayload = sanitizeZeroPciHandoff({
      reasonCode: params.reasonCode,
      incidentId: escalation.incident.incident_id,
      lotId: params.lotId,
      measuredTempC: params.measuredTempC,
      mktCelsius: params.mktCelsius,
      remainingStabilityMin: params.remainingStabilityMin,
      auditChainHead: chain.headHash.slice(0, 16),
      summary: params.summary,
      complianceProfile: 'FDA-21CFR11-GDP',
      region: 'Singapore'
    });

    this.session.status = 'escalated';
    this.session.endedAt = new Date().toISOString();
    this.session.pendingProposal = null;
    this.hub.notifyLedgerUpdated('qa_escalation');
    this.hub.upsertSession(this.session);

    this.emitOutbound({
      type: 'end',
      handoffData: handoffPayload
    });
  }

  private async streamShortSystemReply(text: string, interruptible: InterruptibleMode): Promise<void> {
    const turnStartMs = performance.now();
    const turnId = `SYS-${Date.now().toString(36).toUpperCase()}`;
    await this.streamResponseTurn({
      turnId,
      turnStartMs,
      plan: {
        responseText: text,
        interruptible,
        preemptible: interruptible !== false,
        lang: this.session.activeLang
      }
    });
  }

  private async streamResponseTurn(params: {
    turnId: string;
    turnStartMs: number;
    plan: {
      responseText: string;
      interruptible: InterruptibleMode;
      preemptible: boolean;
      lang: string;
    };
  }): Promise<void> {
    const { turnId, turnStartMs, plan } = params;
    const abortController = new AbortController();
    const entryId = `TR-${crypto.randomBytes(3).toString('hex')}`;

    const entry: TranscriptEntry = {
      id: entryId,
      turnId,
      role: 'agent',
      text: '',
      timestamp: new Date().toISOString(),
      lang: plan.lang,
      interruptible: plan.interruptible
    };
    this.session.transcript.push(entry);

    const turnState: ActiveTurnState = {
      turnId,
      abortController,
      plannedText: plan.responseText,
      sentText: '',
      transcriptEntryId: entryId,
      startedAtMs: turnStartMs,
      firstTokenEmitted: false,
      interruptible: plan.interruptible
    };
    this.activeTurn = turnState;
    this.hub.upsertSession(this.session);

    const stream = streamPlanTokens({
      config: this.hub.config,
      plan,
      transcript: this.session.transcript,
      signal: abortController.signal,
      pacingMs: this.customPacingMs
    });

    const bufferedTokens: string[] = [];
    for await (const token of stream) {
      if (abortController.signal.aborted || this.closed) {
        return;
      }
      if (!turnState.firstTokenEmitted) {
        turnState.firstTokenEmitted = true;
        const ttftMs = Number((performance.now() - turnStartMs).toFixed(2));
        this.hub.recordLatency({
          turnId,
          sessionId: this.session.sessionId,
          timestamp: new Date().toISOString(),
          kind: 'ttft',
          durationMs: ttftMs,
          slaTargetMs: 400,
          withinSla: ttftMs <= 400,
          detail: `Provider=${this.hub.config.llmProvider}`
        });
      }
      bufferedTokens.push(token);
      turnState.sentText += token;
      entry.text = turnState.sentText;

      this.emitOutbound({
        type: 'text',
        token,
        last: false,
        interruptible: plan.interruptible,
        preemptible: plan.preemptible,
        lang: plan.lang
      });

      if (bufferedTokens.length === 1 || bufferedTokens.length % 3 === 0) {
        this.hub.upsertSession(this.session);
      }
    }

    if (abortController.signal.aborted || this.closed) {
      return;
    }

    // Final terminator token frame (`last: true`) per Twilio ConversationRelay spec
    this.emitOutbound({
      type: 'text',
      token: '',
      last: true,
      interruptible: plan.interruptible,
      preemptible: plan.preemptible,
      lang: plan.lang
    });

    if (this.activeTurn?.turnId === turnId) {
      this.activeTurn = null;
    }
    this.hub.upsertSession(this.session);
  }
}
