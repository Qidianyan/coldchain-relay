import crypto from 'node:crypto';
import { ColdChainLedger, IncidentRecord, OperatorRecord, ShipmentLot } from './ledger.js';
import { assessThermalExcursion, StabilityAssessment } from './mkt.js';
import { FirewallActionType, PendingCommitProposal } from '../protocol/types.js';

export interface TelemetryInspectionResult {
  lot: ShipmentLot;
  assessment: StabilityAssessment;
}

export interface DtmfCommitResult {
  status: 'COMMITTED' | 'INVALID_PIN' | 'LOCKED_OUT_ESCALATE' | 'NO_PENDING_PROPOSAL';
  remainingAttempts?: number;
  operator?: OperatorRecord;
  incident?: IncidentRecord;
  lot?: ShipmentLot;
  auditHash?: string;
  policyMessage: string;
}

/**
 * Neuro-Symbolic Deterministic Safety & Tool-Execution Firewall.
 *
 * Core Invariants:
 * 1. Tier 0 tools (telemetry lookup, Arrhenius MKT physics) may run freely via voice.
 * 2. Tier 1 state-mutating tools (Dispatch Backup Reefer, GDP Quarantine, Dry-Ice Transfer)
 *    are NEVER executable from untrusted speech transcripts alone.
 * 3. Every Tier 1 mutation requires a PendingCommitProposal + non-interruptible voice read-back
 *    + out-of-band 4-digit DTMF keypad PIN verified via constant-time SHA-256 comparison.
 * 4. Three failed DTMF attempts trigger automatic lockout and QA Supervisor escalation.
 */
export class SafetyFirewall {
  private readonly ledger: ColdChainLedger;

  constructor(ledger: ColdChainLedger) {
    this.ledger = ledger;
  }

  public inspectLotTelemetry(params: {
    lotId: string;
    measuredTempC?: number;
    excursionDurationMin?: number;
  }): TelemetryInspectionResult | null {
    const lot = this.ledger.getLot(params.lotId);
    if (!lot) return null;

    const currentTempC = params.measuredTempC ?? lot.current_temp_c;
    const excursionDurationMin = params.excursionDurationMin ?? (currentTempC > lot.max_temp_c ? 12 : 1);

    const assessment = assessThermalExcursion({
      baselineTempC: lot.baseline_temp_c,
      baselineHours: lot.baseline_hours,
      currentTempC,
      excursionDurationMin,
      maxAllowedTempC: lot.max_temp_c,
      maxMktCeilingC: lot.max_mkt_c,
      totalExcursionBudgetDegMin: lot.budget_deg_min,
      consumedBudgetDegMin: lot.consumed_deg_min
    });

    return { lot, assessment };
  }

  /**
   * Explicitly rejects direct voice-only state mutation attempts (used for auditability & tests).
   */
  public assertVoiceOnlyMutationBlocked(callSid: string, lotId: string, attemptedAction: FirewallActionType): {
    allowed: false;
    code: 'FIREWALL_BLOCKED_VOICE_ONLY_MUTATION';
    reason: string;
  } {
    this.ledger.recordAuditEvent({
      callSid,
      lotId,
      eventType: 'FIREWALL_BLOCKED_VOICE_ONLY_MUTATION',
      actor: 'SAFETY_FIREWALL',
      payload: {
        attemptedAction,
        rule: 'FDA-21CFR11-DTMF-2FA-REQUIRED'
      }
    });
    return {
      allowed: false,
      code: 'FIREWALL_BLOCKED_VOICE_ONLY_MUTATION',
      reason: `Action ${attemptedAction} on ${lotId} is blocked from speech-only execution. 4-digit DTMF keypad authorization is required.`
    };
  }

  public armCommitProposal(params: {
    callSid: string;
    lot: ShipmentLot;
    action: FirewallActionType;
    assessment: StabilityAssessment;
  }): PendingCommitProposal {
    const { callSid, lot, action, assessment } = params;
    const proposalId = `PROP-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;

    const actionHuman =
      action === 'ISSUE_GDP_QUARANTINE'
        ? `GDP Quarantine Hold on ${lot.lot_id}`
        : action === 'AUTHORIZE_DRY_ICE_TRANSFER'
          ? `Dry-Ice Emergency Transfer at ${lot.nearest_depot}`
          : `Dispatch Backup Reefer ${lot.backup_reefer_id} (ETA ${lot.backup_eta_min} min) to ${lot.current_location}`;

    const proposal: PendingCommitProposal = {
      proposalId,
      lotId: lot.lot_id,
      action,
      measuredTempC: assessment.currentTempC,
      mktCelsius: assessment.mktCelsius,
      remainingStabilityMin: assessment.remainingStabilityMin,
      targetDepot: lot.nearest_depot,
      backupUnitId: lot.backup_reefer_id,
      etaMinutes: lot.backup_eta_min,
      summary: actionHuman,
      requiredPinDigits: 4,
      failedAttempts: 0,
      maxAttempts: 3,
      createdAt: new Date().toISOString()
    };

    this.ledger.recordAuditEvent({
      callSid,
      lotId: lot.lot_id,
      eventType: 'PROPOSAL_ARMED_AWAITING_DTMF',
      actor: 'SAFETY_FIREWALL',
      payload: {
        proposalId,
        action,
        measuredTempC: assessment.currentTempC,
        mktCelsius: assessment.mktCelsius,
        remainingStabilityMin: assessment.remainingStabilityMin
      }
    });

    return proposal;
  }

  public verifyAndCommitDtmf(params: {
    callSid: string;
    proposal: PendingCommitProposal | null;
    pin: string;
  }): DtmfCommitResult {
    const { callSid, proposal, pin } = params;
    if (!proposal) {
      return {
        status: 'NO_PENDING_PROPOSAL',
        policyMessage: 'No pending dispatch proposal is armed for DTMF authorization.'
      };
    }

    const operator = this.ledger.findOperatorByPin(pin);
    if (!operator) {
      proposal.failedAttempts += 1;
      const remaining = Math.max(0, proposal.maxAttempts - proposal.failedAttempts);
      this.ledger.recordAuditEvent({
        callSid,
        lotId: proposal.lotId,
        eventType: 'DTMF_PIN_REJECTED',
        actor: 'SAFETY_FIREWALL',
        payload: {
          proposalId: proposal.proposalId,
          failedAttempts: proposal.failedAttempts,
          remainingAttempts: remaining
        }
      });

      if (proposal.failedAttempts >= proposal.maxAttempts) {
        return {
          status: 'LOCKED_OUT_ESCALATE',
          remainingAttempts: 0,
          policyMessage:
            'Maximum DTMF authorization attempts exceeded. Locking proposal and escalating immediately to QA Supervisor.'
        };
      }

      return {
        status: 'INVALID_PIN',
        remainingAttempts: remaining,
        policyMessage: `Dispatcher PIN rejected. ${remaining} attempt${remaining === 1 ? '' : 's'} remaining. Re-enter your 4-digit keypad PIN.`
      };
    }

    const committed = this.ledger.commitVerifiedDispatchAction({
      callSid,
      lotId: proposal.lotId,
      action: proposal.action,
      measuredTempC: proposal.measuredTempC,
      mktCelsius: proposal.mktCelsius,
      remainingStabilityMin: proposal.remainingStabilityMin,
      operator,
      notes: `${proposal.summary} | Proposal ${proposal.proposalId} authorized via 4-digit DTMF keypad.`
    });

    return {
      status: 'COMMITTED',
      operator,
      incident: committed.incident,
      lot: committed.lot,
      auditHash: committed.auditEntry.entry_hash,
      policyMessage: `Verified ${operator.name} (${operator.operator_id}). Committed ${proposal.action} on ${proposal.lotId}. Incident ${committed.incident.incident_id}.`
    };
  }
}
