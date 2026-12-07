import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { FirewallActionType } from '../protocol/types.js';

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
  status: 'IN_TRANSIT' | 'EXCURSION_ACTIVE' | 'BACKUP_DISPATCHED' | 'DRY_ICE_AUTHORIZED' | 'QUARANTINED';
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
  delivery_mode: 'local_outbox' | 'twilio_rest';
  status: string;
  provider_sid: string;
}

export interface OperatorRecord {
  operator_id: string;
  name: string;
  role: string;
  hub: string;
  pin_hash: string;
}

const PIN_SALT = 'coldchain-relay-sg-21cfr11-v1';

export function hashOperatorPin(pin: string): string {
  return crypto.createHash('sha256').update(`${PIN_SALT}:${pin}`).digest('hex');
}

export function computeAuditHash(fields: {
  prevHash: string;
  eventId: string;
  timestamp: string;
  callSid: string;
  lotId: string;
  eventType: string;
  actor: string;
  payloadJson: string;
}): string {
  const canonical = [
    fields.prevHash,
    fields.eventId,
    fields.timestamp,
    fields.callSid,
    fields.lotId,
    fields.eventType,
    fields.actor,
    fields.payloadJson
  ].join('|');
  return crypto.createHash('sha256').update(canonical, 'utf8').digest('hex');
}

export class ColdChainLedger {
  private readonly db: DatabaseSync;
  public readonly dbPath: string;

  constructor(dbPath: string) {
    this.dbPath = dbPath;
    if (dbPath !== ':memory:') {
      fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    }
    this.db = new DatabaseSync(dbPath);
    this.initSchema();
    this.seedDefaultsIfEmpty();
  }

  private initSchema(): void {
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      PRAGMA foreign_keys = ON;
      PRAGMA busy_timeout = 5000;

      CREATE TABLE IF NOT EXISTS operators (
        operator_id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        role TEXT NOT NULL,
        hub TEXT NOT NULL,
        pin_hash TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS shipment_lots (
        lot_id TEXT PRIMARY KEY,
        product_name TEXT NOT NULL,
        cargo_value_usd INTEGER NOT NULL,
        origin_hub TEXT NOT NULL,
        current_location TEXT NOT NULL,
        reefer_unit TEXT NOT NULL,
        driver_name TEXT NOT NULL,
        driver_phone TEXT NOT NULL,
        min_temp_c REAL NOT NULL,
        max_temp_c REAL NOT NULL,
        max_mkt_c REAL NOT NULL,
        baseline_temp_c REAL NOT NULL,
        baseline_hours REAL NOT NULL,
        budget_deg_min REAL NOT NULL,
        consumed_deg_min REAL NOT NULL,
        current_temp_c REAL NOT NULL,
        status TEXT NOT NULL,
        nearest_depot TEXT NOT NULL,
        backup_reefer_id TEXT NOT NULL,
        backup_eta_min INTEGER NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS incidents (
        incident_id TEXT PRIMARY KEY,
        lot_id TEXT NOT NULL,
        call_sid TEXT NOT NULL,
        action TEXT NOT NULL,
        measured_temp_c REAL NOT NULL,
        mkt_celsius REAL NOT NULL,
        remaining_stability_min INTEGER NOT NULL,
        operator_id TEXT NOT NULL,
        dtmf_verified INTEGER NOT NULL,
        status TEXT NOT NULL,
        notes TEXT NOT NULL,
        created_at TEXT NOT NULL,
        FOREIGN KEY (lot_id) REFERENCES shipment_lots(lot_id)
      );

      CREATE TABLE IF NOT EXISTS audit_chain (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        event_id TEXT NOT NULL UNIQUE,
        timestamp TEXT NOT NULL,
        call_sid TEXT NOT NULL,
        lot_id TEXT NOT NULL,
        event_type TEXT NOT NULL,
        actor TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        prev_hash TEXT NOT NULL,
        entry_hash TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS sms_outbox (
        sms_id TEXT PRIMARY KEY,
        created_at TEXT NOT NULL,
        call_sid TEXT NOT NULL,
        to_number TEXT NOT NULL,
        from_number TEXT NOT NULL,
        body TEXT NOT NULL,
        delivery_mode TEXT NOT NULL,
        status TEXT NOT NULL,
        provider_sid TEXT NOT NULL
      );
    `);
  }

  public seedDefaultsIfEmpty(): void {
    const countRow = this.db.prepare('SELECT COUNT(*) AS cnt FROM shipment_lots').get() as { cnt: number };
    if (countRow.cnt > 0) return;

    const now = new Date().toISOString();
    this.withImmediateTransaction(() => {
      const insertOp = this.db.prepare(
        'INSERT OR IGNORE INTO operators (operator_id, name, role, hub, pin_hash) VALUES (?, ?, ?, ?, ?)'
      );
      // Demo dispatcher PINs documented in UI & README (hashed with SHA-256, never stored plaintext)
      insertOp.run('OP-SG-01', 'Mateo Lim', 'Senior Cold-Chain Dispatcher', 'Tuas Biologics Hub, Singapore', hashOperatorPin('7429'));
      insertOp.run('OP-SG-02', 'Dr. Priya Nair', 'GDP Quality Assurance Lead', 'Changi Bio-Freight Annex, Singapore', hashOperatorPin('8814'));
      insertOp.run('OP-US-09', 'Hector Alvarez', 'Northeast Reefer Coordinator', 'Newark Pharma Terminal, NJ', hashOperatorPin('5036'));

      const insertLot = this.db.prepare(`
        INSERT OR IGNORE INTO shipment_lots (
          lot_id, product_name, cargo_value_usd, origin_hub, current_location, reefer_unit,
          driver_name, driver_phone, min_temp_c, max_temp_c, max_mkt_c, baseline_temp_c,
          baseline_hours, budget_deg_min, consumed_deg_min, current_temp_c, status,
          nearest_depot, backup_reefer_id, backup_eta_min, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);

      insertLot.run(
        'LOT-SG-408',
        'Insulin Glargine 100U Biologic Pens (4,200 cartons)',
        420000,
        'Tuas Biologics Hub #04, Singapore',
        'AYE Westbound Exit 18 (Tuas Corridor, Singapore)',
        'TRK-SG-882',
        'Mateo Lim',
        '+6569990408',
        2.0,
        8.0,
        8.0,
        4.1,
        14.0,
        92.0,
        14.0,
        4.4,
        'IN_TRANSIT',
        'Jurong Cold Annex Bay B3 (4.2 km)',
        'REEFER-SG-904',
        11,
        now
      );

      insertLot.run(
        'LOT-SG-402',
        'Monoclonal Antibody Vial Batch MAb-19B',
        680000,
        'Woodlands Bio-Park, Singapore',
        'Changi Cargo Apron Stand C12, Singapore',
        'TRK-SG-417',
        'Kenji Tan',
        '+6569990402',
        2.0,
        8.0,
        7.5,
        3.8,
        22.0,
        68.0,
        6.0,
        4.0,
        'IN_TRANSIT',
        'Changi Tarmac Cryo Vault #2 (1.1 km)',
        'REEFER-SG-211',
        6,
        now
      );

      insertLot.run(
        'LOT-I95-219',
        'mRNA Respiratory Vaccine Fill Lot R-219',
        910000,
        'Newark Pharma Terminal, NJ',
        'I-95 Southbound Milepost 74 (Cranbury, NJ)',
        'TRK-US-219',
        'Hector Alvarez',
        '+18005550142',
        2.0,
        8.0,
        7.8,
        3.5,
        18.0,
        75.0,
        10.0,
        4.2,
        'IN_TRANSIT',
        'Edison GDP Cold Cross-Dock #7 (6.8 km)',
        'REEFER-US-608',
        14,
        now
      );

      insertLot.run(
        'LOT-NRT-774',
        'Factor VIII Lyophilized Plasma Concentrate',
        540000,
        'Narita Cargo Cold Center, JP',
        'Changi Bio-Transit Gate 9, Singapore',
        'TRK-JP-774',
        'Haruka Sato',
        '+6569990774',
        2.0,
        8.0,
        8.0,
        4.0,
        11.0,
        110.0,
        8.0,
        4.1,
        'IN_TRANSIT',
        'Changi Bio-Freight Annex (0.9 km)',
        'REEFER-SG-305',
        5,
        now
      );

      this.appendAuditUnlocked({
        callSid: 'SYSTEM-GENESIS',
        lotId: 'ALL',
        eventType: 'LEDGER_GENESIS',
        actor: 'SYSTEM',
        payload: {
          compliance: 'FDA-21CFR11-GDP',
          hub: 'Singapore',
          seededLots: 4,
          seededOperators: 3
        }
      });
    });
  }

  public resetDemoState(): void {
    this.withImmediateTransaction(() => {
      this.db.exec('DELETE FROM incidents; DELETE FROM sms_outbox; DELETE FROM audit_chain; DELETE FROM shipment_lots; DELETE FROM operators;');
    });
    this.seedDefaultsIfEmpty();
  }

  public withImmediateTransaction<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      this.db.exec('COMMIT');
      return result;
    } catch (err) {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        // ignore rollback error when already closed
      }
      throw err;
    }
  }

  public listLots(): ShipmentLot[] {
    return this.db.prepare('SELECT * FROM shipment_lots ORDER BY lot_id ASC').all() as unknown as ShipmentLot[];
  }

  public getLot(lotId: string): ShipmentLot | null {
    const normalized = normalizeLotId(lotId);
    const exact = this.db.prepare('SELECT * FROM shipment_lots WHERE UPPER(lot_id) = ?').get(normalized) as unknown as ShipmentLot | undefined;
    if (exact) return exact;

    // Allow shorthand numeric lookup like "408" -> "LOT-SG-408"
    const digits = lotId.replace(/\D/g, '');
    if (digits.length >= 3) {
      const fuzzy = this.db
        .prepare('SELECT * FROM shipment_lots WHERE lot_id LIKE ? ORDER BY lot_id ASC LIMIT 1')
        .get(`%${digits}%`) as unknown as ShipmentLot | undefined;
      if (fuzzy) return fuzzy;
    }
    return null;
  }

  public findOperatorByPin(pin: string): OperatorRecord | null {
    const candidateHash = hashOperatorPin(pin);
    const allOps = this.db.prepare('SELECT * FROM operators').all() as unknown as OperatorRecord[];
    const candBuf = Buffer.from(candidateHash, 'utf8');
    for (const op of allOps) {
      const opBuf = Buffer.from(op.pin_hash, 'utf8');
      if (candBuf.length === opBuf.length && crypto.timingSafeEqual(candBuf, opBuf)) {
        return op;
      }
    }
    return null;
  }

  public commitVerifiedDispatchAction(params: {
    callSid: string;
    lotId: string;
    action: FirewallActionType;
    measuredTempC: number;
    mktCelsius: number;
    remainingStabilityMin: number;
    operator: OperatorRecord;
    notes: string;
  }): { incident: IncidentRecord; lot: ShipmentLot; auditEntry: AuditChainEntry } {
    return this.withImmediateTransaction(() => {
      const lot = this.getLot(params.lotId);
      if (!lot) {
        throw new Error(`Lot not found: ${params.lotId}`);
      }

      const now = new Date().toISOString();
      const nextStatus: ShipmentLot['status'] =
        params.action === 'ISSUE_GDP_QUARANTINE'
          ? 'QUARANTINED'
          : params.action === 'AUTHORIZE_DRY_ICE_TRANSFER'
            ? 'DRY_ICE_AUTHORIZED'
            : 'BACKUP_DISPATCHED';

      const incidentId = `INC-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;

      this.db
        .prepare(
          'UPDATE shipment_lots SET current_temp_c = ?, status = ?, updated_at = ? WHERE lot_id = ?'
        )
        .run(params.measuredTempC, nextStatus, now, lot.lot_id);

      this.db
        .prepare(
          `INSERT INTO incidents (
            incident_id, lot_id, call_sid, action, measured_temp_c, mkt_celsius,
            remaining_stability_min, operator_id, dtmf_verified, status, notes, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          incidentId,
          lot.lot_id,
          params.callSid,
          params.action,
          params.measuredTempC,
          params.mktCelsius,
          params.remainingStabilityMin,
          params.operator.operator_id,
          1,
          'COMMITTED',
          params.notes,
          now
        );

      const auditEntry = this.appendAuditUnlocked({
        callSid: params.callSid,
        lotId: lot.lot_id,
        eventType: `DTMF_VERIFIED_${params.action}`,
        actor: `${params.operator.operator_id} (${params.operator.name})`,
        payload: {
          incidentId,
          measuredTempC: params.measuredTempC,
          mktCelsius: params.mktCelsius,
          remainingStabilityMin: params.remainingStabilityMin,
          nextStatus,
          backupReeferId: lot.backup_reefer_id,
          nearestDepot: lot.nearest_depot
        }
      });

      const updatedLot = this.getLot(lot.lot_id)!;
      const incident = this.db
        .prepare('SELECT * FROM incidents WHERE incident_id = ?')
        .get(incidentId) as unknown as IncidentRecord;

      return { incident, lot: updatedLot, auditEntry };
    });
  }

  public recordAuditEvent(params: {
    callSid: string;
    lotId: string;
    eventType: string;
    actor: string;
    payload: Record<string, unknown>;
  }): AuditChainEntry {
    return this.withImmediateTransaction(() => this.appendAuditUnlocked(params));
  }

  public recordEscalationIncident(params: {
    callSid: string;
    lotId: string;
    reasonCode: string;
    measuredTempC: number;
    mktCelsius: number;
    remainingStabilityMin: number;
    notes: string;
  }): { incident: IncidentRecord; auditEntry: AuditChainEntry } {
    return this.withImmediateTransaction(() => {
      const lot = this.getLot(params.lotId) || this.listLots()[0];
      const now = new Date().toISOString();
      const incidentId = `ESC-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;

      if (lot) {
        this.db
          .prepare('UPDATE shipment_lots SET current_temp_c = ?, status = ?, updated_at = ? WHERE lot_id = ?')
          .run(params.measuredTempC, 'EXCURSION_ACTIVE', now, lot.lot_id);
      }

      this.db
        .prepare(
          `INSERT INTO incidents (
            incident_id, lot_id, call_sid, action, measured_temp_c, mkt_celsius,
            remaining_stability_min, operator_id, dtmf_verified, status, notes, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          incidentId,
          lot.lot_id,
          params.callSid,
          `QA_ESCALATION:${params.reasonCode}`,
          params.measuredTempC,
          params.mktCelsius,
          params.remainingStabilityMin,
          'QA-SUPERVISOR-QUEUE',
          0,
          'ESCALATED',
          params.notes,
          now
        );

      const auditEntry = this.appendAuditUnlocked({
        callSid: params.callSid,
        lotId: lot.lot_id,
        eventType: 'QA_HANDOFF_ESCALATED',
        actor: 'SAFETY_FIREWALL',
        payload: {
          incidentId,
          reasonCode: params.reasonCode,
          measuredTempC: params.measuredTempC,
          mktCelsius: params.mktCelsius,
          notes: params.notes
        }
      });

      const incident = this.db
        .prepare('SELECT * FROM incidents WHERE incident_id = ?')
        .get(incidentId) as unknown as IncidentRecord;
      return { incident, auditEntry };
    });
  }

  public recordSmsReceipt(params: {
    callSid: string;
    toNumber: string;
    fromNumber: string;
    body: string;
    deliveryMode: 'local_outbox' | 'twilio_rest';
    status: string;
    providerSid: string;
  }): SmsOutboxEntry {
    return this.withImmediateTransaction(() => {
      const smsId = `SMS-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
      const now = new Date().toISOString();
      this.db
        .prepare(
          `INSERT INTO sms_outbox (
            sms_id, created_at, call_sid, to_number, from_number, body, delivery_mode, status, provider_sid
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          smsId,
          now,
          params.callSid,
          params.toNumber,
          params.fromNumber,
          params.body,
          params.deliveryMode,
          params.status,
          params.providerSid
        );
      return this.db.prepare('SELECT * FROM sms_outbox WHERE sms_id = ?').get(smsId) as unknown as SmsOutboxEntry;
    });
  }

  public listIncidents(limit = 30): IncidentRecord[] {
    return this.db
      .prepare('SELECT * FROM incidents ORDER BY created_at DESC LIMIT ?')
      .all(limit) as unknown as IncidentRecord[];
  }

  public listAuditChain(limit = 50): AuditChainEntry[] {
    return this.db
      .prepare('SELECT * FROM audit_chain ORDER BY seq DESC LIMIT ?')
      .all(limit) as unknown as AuditChainEntry[];
  }

  public listSmsOutbox(limit = 25): SmsOutboxEntry[] {
    return this.db
      .prepare('SELECT * FROM sms_outbox ORDER BY created_at DESC LIMIT ?')
      .all(limit) as unknown as SmsOutboxEntry[];
  }

  /**
   * Verifies the entire 21 CFR Part 11 SHA-256 hash chain from genesis to head.
   */
  public verifyAuditChain(): { valid: boolean; totalEntries: number; headHash: string; brokenAtSeq: number | null } {
    const rows = this.db.prepare('SELECT * FROM audit_chain ORDER BY seq ASC').all() as unknown as AuditChainEntry[];
    let expectedPrev = '0'.repeat(64);
    let headHash = expectedPrev;

    for (const row of rows) {
      if (row.prev_hash !== expectedPrev) {
        return { valid: false, totalEntries: rows.length, headHash: row.entry_hash, brokenAtSeq: row.seq };
      }
      const recomputed = computeAuditHash({
        prevHash: row.prev_hash,
        eventId: row.event_id,
        timestamp: row.timestamp,
        callSid: row.call_sid,
        lotId: row.lot_id,
        eventType: row.event_type,
        actor: row.actor,
        payloadJson: row.payload_json
      });
      if (recomputed !== row.entry_hash) {
        return { valid: false, totalEntries: rows.length, headHash: row.entry_hash, brokenAtSeq: row.seq };
      }
      expectedPrev = row.entry_hash;
      headHash = row.entry_hash;
    }

    return { valid: true, totalEntries: rows.length, headHash, brokenAtSeq: null };
  }

  /**
   * Raw SQL helper strictly for tamper-detection unit tests.
   */
  public rawExecForTest(sql: string): void {
    this.db.exec(sql);
  }

  public close(): void {
    this.db.close();
  }

  private appendAuditUnlocked(params: {
    callSid: string;
    lotId: string;
    eventType: string;
    actor: string;
    payload: Record<string, unknown>;
  }): AuditChainEntry {
    const last = this.db
      .prepare('SELECT entry_hash FROM audit_chain ORDER BY seq DESC LIMIT 1')
      .get() as { entry_hash: string } | undefined;
    const prevHash = last?.entry_hash ?? '0'.repeat(64);
    const eventId = `EVT-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
    const timestamp = new Date().toISOString();
    const payloadJson = JSON.stringify(params.payload);
    const entryHash = computeAuditHash({
      prevHash,
      eventId,
      timestamp,
      callSid: params.callSid,
      lotId: params.lotId,
      eventType: params.eventType,
      actor: params.actor,
      payloadJson
    });

    this.db
      .prepare(
        `INSERT INTO audit_chain (
          event_id, timestamp, call_sid, lot_id, event_type, actor, payload_json, prev_hash, entry_hash
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(eventId, timestamp, params.callSid, params.lotId, params.eventType, params.actor, payloadJson, prevHash, entryHash);

    return this.db
      .prepare('SELECT * FROM audit_chain WHERE event_id = ?')
      .get(eventId) as unknown as AuditChainEntry;
  }
}

export function normalizeLotId(raw: string): string {
  return raw.trim().toUpperCase().replace(/\s+/g, '-');
}
