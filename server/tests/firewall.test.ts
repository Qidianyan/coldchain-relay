import { afterEach, describe, expect, it } from 'vitest';
import { ColdChainLedger } from '../src/domain/ledger.js';
import { SafetyFirewall } from '../src/domain/firewall.js';

describe('Deterministic Safety Firewall & SQLite ACID Hash-Chained Ledger', () => {
  const ledgers: ColdChainLedger[] = [];

  afterEach(() => {
    while (ledgers.length > 0) {
      ledgers.pop()?.close();
    }
  });

  function makeLedger() {
    const ledger = new ColdChainLedger(':memory:');
    ledgers.push(ledger);
    return ledger;
  }

  it('blocks direct speech-only state mutation and requires valid 4-digit DTMF PIN commit', () => {
    const ledger = makeLedger();
    const firewall = new SafetyFirewall(ledger);

    const inspected = firewall.inspectLotTelemetry({ lotId: '408', measuredTempC: 9.6, excursionDurationMin: 12 });
    expect(inspected).not.toBeNull();
    expect(inspected!.lot.lot_id).toBe('LOT-SG-408');

    const block = firewall.assertVoiceOnlyMutationBlocked('CA-UNIT-01', 'LOT-SG-408', 'DISPATCH_BACKUP_REEFER');
    expect(block.allowed).toBe(false);
    expect(block.code).toBe('FIREWALL_BLOCKED_VOICE_ONLY_MUTATION');
    expect(ledger.getLot('LOT-SG-408')!.status).toBe('IN_TRANSIT');

    const proposal = firewall.armCommitProposal({
      callSid: 'CA-UNIT-01',
      lot: inspected!.lot,
      action: 'DISPATCH_BACKUP_REEFER',
      assessment: inspected!.assessment
    });

    const badTry = firewall.verifyAndCommitDtmf({ callSid: 'CA-UNIT-01', proposal, pin: '0000' });
    expect(badTry.status).toBe('INVALID_PIN');
    expect(badTry.remainingAttempts).toBe(2);
    expect(ledger.getLot('LOT-SG-408')!.status).toBe('IN_TRANSIT');

    const goodTry = firewall.verifyAndCommitDtmf({ callSid: 'CA-UNIT-01', proposal, pin: '7429' });
    expect(goodTry.status).toBe('COMMITTED');
    expect(goodTry.operator?.operator_id).toBe('OP-SG-01');
    expect(goodTry.lot?.status).toBe('BACKUP_DISPATCHED');
    expect(goodTry.lot?.current_temp_c).toBe(9.6);
    expect(ledger.listIncidents(10).length).toBe(1);
    expect(ledger.verifyAuditChain().valid).toBe(true);
  });

  it('locks out and escalates after 3 failed DTMF PIN attempts', () => {
    const ledger = makeLedger();
    const firewall = new SafetyFirewall(ledger);
    const inspected = firewall.inspectLotTelemetry({ lotId: 'LOT-SG-402', measuredTempC: 10.4 });
    const proposal = firewall.armCommitProposal({
      callSid: 'CA-LOCK-01',
      lot: inspected!.lot,
      action: 'DISPATCH_BACKUP_REEFER',
      assessment: inspected!.assessment
    });

    expect(firewall.verifyAndCommitDtmf({ callSid: 'CA-LOCK-01', proposal, pin: '1111' }).status).toBe('INVALID_PIN');
    expect(firewall.verifyAndCommitDtmf({ callSid: 'CA-LOCK-01', proposal, pin: '2222' }).status).toBe('INVALID_PIN');
    const third = firewall.verifyAndCommitDtmf({ callSid: 'CA-LOCK-01', proposal, pin: '3333' });
    expect(third.status).toBe('LOCKED_OUT_ESCALATE');
    expect(ledger.getLot('LOT-SG-402')!.status).toBe('IN_TRANSIT');
  });

  it('cryptographically detects tampering in the 21 CFR Part 11 SHA-256 audit chain', () => {
    const ledger = makeLedger();
    ledger.recordAuditEvent({
      callSid: 'CA-TAMPER-01',
      lotId: 'LOT-SG-408',
      eventType: 'TEST_EVENT_1',
      actor: 'OP-SG-01',
      payload: { tempC: 9.6 }
    });
    ledger.recordAuditEvent({
      callSid: 'CA-TAMPER-01',
      lotId: 'LOT-SG-408',
      eventType: 'TEST_EVENT_2',
      actor: 'OP-SG-01',
      payload: { tempC: 9.8 }
    });

    const before = ledger.verifyAuditChain();
    expect(before.valid).toBe(true);
    expect(before.totalEntries).toBe(3);

    // Tamper with middle audit row directly in SQLite
    ledger.rawExecForTest(`UPDATE audit_chain SET payload_json = '{"tempC":4.0}' WHERE seq = 2;`);
    const after = ledger.verifyAuditChain();
    expect(after.valid).toBe(false);
    expect(after.brokenAtSeq).toBe(2);
  });
});
