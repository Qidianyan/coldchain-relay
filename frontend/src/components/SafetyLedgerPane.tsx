import { useState } from 'react';
import { ApiStateResponse, SessionSnapshot } from '../types';

interface SafetyLedgerPaneProps {
  state: ApiStateResponse | null;
  session: SessionSnapshot | null;
}

type LedgerTab = 'incidents' | 'sms' | 'audit';

export function SafetyLedgerPane({ state, session }: SafetyLedgerPaneProps) {
  const [activeTab, setActiveTab] = useState<LedgerTab>('incidents');

  const proposal = session?.pendingProposal ?? null;
  const activeLotId = proposal?.lotId || session?.activeLotId || 'LOT-SG-408';
  const activeLot = state?.lots.find((l) => l.lot_id === activeLotId) || state?.lots[0] || null;

  const displayTemp =
    proposal?.measuredTempC ?? session?.lastMeasuredTempC ?? activeLot?.current_temp_c ?? 4.4;
  const displayMkt = proposal?.mktCelsius ?? session?.lastMktCelsius ?? activeLot?.baseline_temp_c ?? 4.1;
  const displayStability = proposal?.remainingStabilityMin ?? session?.remainingStabilityMin ?? 240;

  const panelTone = proposal
    ? proposal.remainingStabilityMin <= 10
      ? 'breached'
      : 'armed'
    : '';

  const auditVer = state?.auditVerification;

  return (
    <section className="pane pane-ledger" aria-labelledby="safety-ledger-heading">
      <div className="pane-header">
        <div>
          <h2 id="safety-ledger-heading" className="pane-title">
            Safety Firewall &amp; ACID Ledger
          </h2>
          <p className="pane-sub">USP 1079 Arrhenius MKT engine and SQLite tamper-evident log</p>
        </div>
        <span className={`status-pill ${proposal ? 'warn' : 'safe'}`}>
          {proposal ? 'DTMF Gate Armed' : 'Policy Ready'}
        </span>
      </div>

      <div className={`firewall-panel ${panelTone}`}>
        <div className="dtmf-header-row">
          <h3 className="section-heading">
            Active lot monitor ({activeLot?.lot_id || 'LOT-SG-408'})
          </h3>
          <span className="status-pill">
            {activeLot ? activeLot.status.replaceAll('_', ' ') : 'IN TRANSIT'}
          </span>
        </div>

        <div className="thermal-grid">
          <div className="thermal-cell">
            <div className="metric-label">Cabin temp</div>
            <div className="thermal-num">{displayTemp.toFixed(1)} C</div>
          </div>
          <div className="thermal-cell">
            <div className="metric-label">Arrhenius MKT</div>
            <div className="thermal-num">{displayMkt.toFixed(2)} C</div>
          </div>
          <div className="thermal-cell">
            <div className="metric-label">Stability left</div>
            <div className="thermal-num">{displayStability} min</div>
          </div>
        </div>

        <p className="dtmf-hint">
          {proposal ? (
            <>
              <strong>Voice-only write blocked.</strong> Proposal{' '}
              <span className="mono-code">{proposal.proposalId}</span> awaits 4-digit DTMF PIN before
              SQLite commit ({proposal.summary}).
            </>
          ) : (
            <>
              Tier 0 telemetry lookup is open to speech. Tier 1 state mutations require 4-digit DTMF
              keypad verification against hashed operator credentials.
            </>
          )}
        </p>
      </div>

      <div className="section-block">
        <h3 className="section-heading">Live SQLite cold-chain manifest</h3>
        <div className="ledger-table-wrap">
          <table className="ledger-table">
            <thead>
              <tr>
                <th>Lot</th>
                <th>Cargo</th>
                <th>Temp</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {(state?.lots || []).map((lot) => {
                const shortStatus =
                  lot.status === 'BACKUP_DISPATCHED'
                    ? 'DISPATCHED'
                    : lot.status === 'DRY_ICE_AUTHORIZED'
                      ? 'DRY ICE'
                      : lot.status === 'EXCURSION_ACTIVE'
                        ? 'EXCURSION'
                        : lot.status.replaceAll('_', ' ');
                return (
                  <tr key={lot.lot_id} className={lot.lot_id === activeLotId ? 'selected-lot' : ''}>
                    <td className="mono-code nowrap-cell">{lot.lot_id}</td>
                    <td>
                      <div>{lot.product_name.split('(')[0].trim()}</div>
                      <div className="pane-sub">{lot.reefer_unit}</div>
                    </td>
                    <td className="mono-code nowrap-cell">{lot.current_temp_c.toFixed(1)} C</td>
                    <td className="nowrap-cell">
                      <span
                        className={`status-pill table-pill ${
                          lot.status === 'BACKUP_DISPATCHED' || lot.status === 'DRY_ICE_AUTHORIZED'
                            ? 'safe'
                            : lot.status === 'QUARANTINED' || lot.status === 'EXCURSION_ACTIVE'
                              ? 'alert'
                              : ''
                        }`}
                      >
                        {shortStatus}
                      </span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      <div className="section-block">
        <div className="tab-bar" role="tablist" aria-label="Ledger records">
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'incidents'}
            className={`filter-chip ${activeTab === 'incidents' ? 'active' : ''}`}
            onClick={() => setActiveTab('incidents')}
          >
            Incidents ({state?.incidents.length ?? 0})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'sms'}
            className={`filter-chip ${activeTab === 'sms' ? 'active' : ''}`}
            onClick={() => setActiveTab('sms')}
          >
            SMS Receipts ({state?.smsOutbox.length ?? 0})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'audit'}
            className={`filter-chip ${activeTab === 'audit' ? 'active' : ''}`}
            onClick={() => setActiveTab('audit')}
          >
            Audit Chain ({state?.auditChain.length ?? 0})
          </button>
        </div>

        <div className="record-list">
          {activeTab === 'incidents' &&
            ((state?.incidents.length ?? 0) === 0 ? (
              <p className="empty-note">
                No committed incidents yet. Authorize a proposal via DTMF PIN 7429 to commit.
              </p>
            ) : (
              state!.incidents.map((inc) => (
                <article key={inc.incident_id} className="record-item">
                  <div className="record-head">
                    <span className="mono-code">{inc.incident_id}</span>
                    <span className={`status-pill ${inc.dtmf_verified ? 'safe' : 'warn'}`}>
                      {inc.dtmf_verified ? 'DTMF Verified' : 'QA Escalated'}
                    </span>
                  </div>
                  <div className="record-meta">
                    {inc.lot_id}: {inc.action} at {inc.measured_temp_c.toFixed(1)} C (MKT{' '}
                    {inc.mkt_celsius.toFixed(2)} C)
                  </div>
                  <div className="record-meta">{inc.notes}</div>
                </article>
              ))
            ))}

          {activeTab === 'sms' &&
            ((state?.smsOutbox.length ?? 0) === 0 ? (
              <p className="empty-note">
                Structured SMS confirmation receipts appear here after DTMF verification.
              </p>
            ) : (
              state!.smsOutbox.map((sms) => (
                <article key={sms.sms_id} className="record-item">
                  <div className="record-head">
                    <span className="mono-code">{sms.to_number}</span>
                    <span className="status-pill safe">{sms.status}</span>
                  </div>
                  <div className="record-meta">{sms.body}</div>
                </article>
              ))
            ))}

          {activeTab === 'audit' &&
            (state?.auditChain || []).map((entry) => (
              <article key={entry.event_id} className="record-item">
                <div className="record-head">
                  <span className="mono-code">
                    #{entry.seq} {entry.event_type}
                  </span>
                  <span className="mono-code">{entry.entry_hash.slice(0, 12)}</span>
                </div>
                <div className="record-meta">
                  Lot {entry.lot_id} by {entry.actor}
                </div>
              </article>
            ))}
        </div>

        <div className="hash-strip">
          <span>21 CFR Part 11 Chain Head</span>
          <span className="mono-code">
            {auditVer ? `${auditVer.headHash.slice(0, 20)}...` : 'pending'}
          </span>
        </div>
      </div>
    </section>
  );
}
