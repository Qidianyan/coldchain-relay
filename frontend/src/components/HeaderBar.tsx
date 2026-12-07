import { ApiStateResponse } from '../types';

interface HeaderBarProps {
  state: ApiStateResponse | null;
  monitorConnected: boolean;
  callConnected: boolean;
  onDial: () => void;
  onHangup: () => void;
  onReset: () => void;
}

export function HeaderBar({
  state,
  monitorConnected,
  callConnected,
  onDial,
  onHangup,
  onReset
}: HeaderBarProps) {
  const summary = state?.latencySummary;
  const auditValid = state?.auditVerification.valid ?? true;
  const auditCount = state?.auditVerification.totalEntries ?? 0;

  return (
    <header className="masthead">
      <div className="brand-cluster">
        <div className="brand-title-row">
          <h1 className="brand-wordmark">ColdChainRelay</h1>
          <span className="brand-tag">Singapore GDP Hub</span>
        </div>
        <p className="brand-subtitle">
          Deterministic biopharma excursion dispatch over Twilio ConversationRelay WebSocket
        </p>
      </div>

      <div className="masthead-metrics" aria-label="Real-time telemetry summary">
        <div className="metric-readout">
          <span className="metric-label">Relay stream</span>
          <span className={`metric-value ${monitorConnected ? 'safe' : 'warn'}`}>
            {monitorConnected ? 'ONLINE' : 'SYNCING'}
          </span>
        </div>
        <div className="metric-readout">
          <span className="metric-label">P95 TTFT (SLA 400ms)</span>
          <span className="metric-value safe">
            {summary && summary.totalTurns > 0 ? `${summary.ttftP95Ms} ms` : '0.00 ms'}
          </span>
        </div>
        <div className="metric-readout">
          <span className="metric-label">Barge-in cancel</span>
          <span className="metric-value">
            {summary && summary.totalInterrupts > 0 ? `${summary.bargeInP95Ms} ms` : '0.00 ms'}
          </span>
        </div>
        <div className="metric-readout">
          <span className="metric-label">SHA-256 audit chain</span>
          <span className={`metric-value ${auditValid ? 'safe' : 'alert'}`}>
            {auditValid ? `VALID (${auditCount})` : 'TAMPERED'}
          </span>
        </div>
      </div>

      <div className="masthead-actions">
        {!callConnected ? (
          <button type="button" className="btn btn-primary" onClick={onDial}>
            Dial Hotline
          </button>
        ) : (
          <button type="button" className="btn btn-danger" onClick={onHangup}>
            End Call
          </button>
        )}
        <button type="button" className="btn" onClick={onReset}>
          Reset Demo
        </button>
      </div>
    </header>
  );
}
