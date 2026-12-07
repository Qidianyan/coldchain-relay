import { useMemo, useState } from 'react';
import { LatencySample, WireFrameRecord } from '../types';

interface ProtocolScopePaneProps {
  frames: WireFrameRecord[];
  latencies: LatencySample[];
  twimlPreview: string;
}

type FrameFilter = 'all' | 'inbound' | 'outbound' | 'firewall';

export function ProtocolScopePane({ frames, latencies, twimlPreview }: ProtocolScopePaneProps) {
  const [filter, setFilter] = useState<FrameFilter>('all');

  const filteredFrames = useMemo(() => {
    const base = filter === 'all' ? frames : frames.filter((f) => f.direction === filter);
    return [...base].reverse();
  }, [frames, filter]);

  const recentSamples = useMemo(() => latencies.slice(-18), [latencies]);
  const scaleHeight = (ms: number): number => {
    // Log-compressed instrument scale (0ms..50ms+): keeps sub-ms and 50ms bars both clearly legible
    const normalized = Math.log10(1 + Math.max(0, ms) * 4) / Math.log10(1 + 50 * 4);
    return Math.min(96, Math.max(12, normalized * 96));
  };
  const slaY = 124 - scaleHeight(50);

  return (
    <section className="pane" aria-labelledby="protocol-scope-heading">
      <div className="pane-header">
        <div>
          <h2 id="protocol-scope-heading" className="pane-title">
            Relay Wire Oscilloscope
          </h2>
          <p className="pane-sub">Real-time Twilio latency telemetry and wire JSON frame inspector</p>
        </div>
        <span className="status-pill">
          <span className="mono-code">{frames.length}</span> frames
        </span>
      </div>

      <div className="section-block">
        <h3 className="section-heading">Turn latency and barge-in cancel timing (log scale)</h3>
        <div className="oscilloscope-well">
          <svg
            className="oscilloscope-svg"
            viewBox="0 0 560 148"
            role="img"
            aria-label="Latency oscilloscope plotting TTFT, barge-in cancel, and DTMF commit durations in milliseconds"
          >
            <line
              x1="44"
              y1="28"
              x2="548"
              y2="28"
              stroke="var(--status-alert)"
              strokeDasharray="4 4"
              strokeWidth="1"
            />
            <line
              x1="44"
              y1={124 - scaleHeight(5)}
              x2="548"
              y2={124 - scaleHeight(5)}
              stroke="var(--border-hairline)"
              strokeWidth="1"
            />
            <line
              x1="44"
              y1={124 - scaleHeight(1)}
              x2="548"
              y2={124 - scaleHeight(1)}
              stroke="var(--border-hairline)"
              strokeWidth="1"
            />
            <line
              x1="44"
              y1="124"
              x2="548"
              y2="124"
              stroke="var(--border-strong)"
              strokeWidth="1"
            />

            <text x="6" y={slaY + 4} fill="var(--status-alert-text)" fontSize="10" fontFamily="var(--font-mono)">
              50ms
            </text>
            <text x="10" y={124 - scaleHeight(5) + 4} fill="var(--ink-muted)" fontSize="10" fontFamily="var(--font-mono)">
              5ms
            </text>
            <text x="10" y={124 - scaleHeight(1) + 4} fill="var(--ink-muted)" fontSize="10" fontFamily="var(--font-mono)">
              1ms
            </text>
            <text x="10" y="128" fill="var(--ink-muted)" fontSize="10" fontFamily="var(--font-mono)">
              0ms
            </text>

            {recentSamples.length === 0 ? (
              <text
                x="296"
                y="78"
                textAnchor="middle"
                fill="var(--ink-muted)"
                fontSize="12"
                fontFamily="var(--font-body)"
              >
                Dial hotline and run a turn to capture live millisecond bars
              </text>
            ) : (
              recentSamples.map((sample, idx) => {
                const slotWidth = 492 / Math.max(recentSamples.length, 8);
                const barWidth = Math.max(12, Math.min(26, slotWidth - 8));
                const x = 52 + idx * slotWidth;
                const height = scaleHeight(sample.durationMs);
                const y = 124 - height;
                const fill =
                  sample.kind === 'barge_in_cancel'
                    ? 'var(--status-alert)'
                    : sample.kind === 'tool_commit'
                      ? 'var(--status-safe)'
                      : 'var(--accent-primary)';
                const label = sample.durationMs < 1 ? sample.durationMs.toFixed(2) : sample.durationMs.toFixed(1);
                return (
                  <g key={`${sample.turnId}-${idx}`}>
                    <rect x={x} y={y} width={barWidth} height={height} rx="2" fill={fill} />
                    <text
                      x={x + barWidth / 2}
                      y={Math.max(14, y - 5)}
                      textAnchor="middle"
                      fill="var(--ink-secondary)"
                      fontSize="9"
                      fontFamily="var(--font-mono)"
                    >
                      {label}
                    </text>
                    <title>
                      {`${sample.kind}: ${sample.durationMs}ms (SLA ${sample.slaTargetMs}ms)`}
                    </title>
                  </g>
                );
              })
            )}
          </svg>

          <div className="osc-legend">
            <span className="legend-item">
              <span className="swatch gold" aria-hidden="true" />
              TTFT (SLA 400ms)
            </span>
            <span className="legend-item">
              <span className="swatch vermilion" aria-hidden="true" />
              Barge-In Cancel (Target 50ms)
            </span>
            <span className="legend-item">
              <span className="swatch emerald" aria-hidden="true" />
              DTMF ACID Commit
            </span>
          </div>
        </div>
      </div>

      <div className="section-block">
        <div className="dtmf-header-row">
          <h3 className="section-heading">Wire protocol frames</h3>
          <div className="filter-row" role="group" aria-label="Filter wire frames">
            {(['all', 'inbound', 'outbound', 'firewall'] as FrameFilter[]).map((key) => (
              <button
                key={key}
                type="button"
                className={`filter-chip ${filter === key ? 'active' : ''}`}
                onClick={() => setFilter(key)}
              >
                {key === 'all'
                  ? 'All'
                  : key === 'inbound'
                    ? 'Twilio In'
                    : key === 'outbound'
                      ? 'Server Out'
                      : 'Firewall'}
              </button>
            ))}
          </div>
        </div>

        <div className="wire-log">
          {filteredFrames.length === 0 ? (
            <p className="empty-note">
              No ConversationRelay frames captured yet. Start a session to inspect live JSON frames.
            </p>
          ) : (
            filteredFrames.map((frame) => {
              const isAlert =
                frame.frameType === 'interrupt' ||
                frame.frameType === 'barge_in_reconciled' ||
                frame.frameType === 'end' ||
                frame.frameType === 'dtmf_locked_out_escalate';
              return (
                <article
                  key={frame.id}
                  className={`wire-frame ${frame.direction} ${isAlert ? 'alert-frame' : ''}`}
                >
                  <div className="wire-frame-head">
                    <span className="wire-type-badge">
                      [{frame.direction.toUpperCase()}] {frame.frameType}
                    </span>
                    <span className="utterance-time">{frame.timestamp.slice(11, 23)}</span>
                  </div>
                  <pre className="wire-json">{JSON.stringify(frame.payload, null, 2)}</pre>
                </article>
              );
            })
          )}
        </div>
      </div>

      <details className="twiml-details">
        <summary>Inspect live TwiML ConversationRelay webhook manifest</summary>
        <pre className="twiml-code">{twimlPreview || 'Loading TwiML manifest...'}</pre>
      </details>
    </section>
  );
}
