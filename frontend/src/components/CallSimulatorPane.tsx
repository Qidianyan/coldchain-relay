import { FormEvent, useEffect, useRef, useState } from 'react';
import { SessionSnapshot } from '../types';

interface CallSimulatorPaneProps {
  callConnected: boolean;
  isAgentStreaming: boolean;
  voiceTtsEnabled: boolean;
  onToggleTts: (enabled: boolean) => void;
  session: SessionSnapshot | null;
  onDial: () => void;
  onSendPrompt: (text: string) => void;
  onBargeIn: (followUp?: string) => void;
  onSendDtmf: (digit: string) => void;
  onRunBargeInDrill: () => void;
}

const KEYPAD_KEYS: Array<{ digit: string; letters: string }> = [
  { digit: '1', letters: '' },
  { digit: '2', letters: 'ABC' },
  { digit: '3', letters: 'DEF' },
  { digit: '4', letters: 'GHI' },
  { digit: '5', letters: 'JKL' },
  { digit: '6', letters: 'MNO' },
  { digit: '7', letters: 'PQRS' },
  { digit: '8', letters: 'TUV' },
  { digit: '9', letters: 'WXYZ' },
  { digit: '*', letters: 'CLR' },
  { digit: '0', letters: '+' },
  { digit: '#', letters: 'QA' }
];

function formatClock(iso: string): string {
  const d = new Date(iso);
  return d.toISOString().slice(11, 19);
}

export function CallSimulatorPane({
  callConnected,
  isAgentStreaming,
  voiceTtsEnabled,
  onToggleTts,
  session,
  onDial,
  onSendPrompt,
  onBargeIn,
  onSendDtmf,
  onRunBargeInDrill
}: CallSimulatorPaneProps) {
  const [draft, setDraft] = useState('');
  const [micActive, setMicActive] = useState(false);
  const transcriptRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (transcriptRef.current) {
      transcriptRef.current.scrollTop = transcriptRef.current.scrollHeight;
    }
  }, [session?.transcript.length]);

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (!draft.trim() || !callConnected) return;
    onSendPrompt(draft);
    setDraft('');
  };

  const handleBrowserMic = () => {
    const win = window as unknown as {
      SpeechRecognition?: new () => {
        lang: string;
        interimResults: boolean;
        onresult: (ev: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void;
        onend: () => void;
        onerror: () => void;
        start: () => void;
      };
      webkitSpeechRecognition?: new () => {
        lang: string;
        interimResults: boolean;
        onresult: (ev: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void;
        onend: () => void;
        onerror: () => void;
        start: () => void;
      };
    };
    const Rec = win.SpeechRecognition || win.webkitSpeechRecognition;
    if (!Rec || !callConnected) return;

    const recognition = new Rec();
    recognition.lang = session?.activeLang || 'en-US';
    recognition.interimResults = false;
    setMicActive(true);
    recognition.onresult = (event) => {
      const spoken = event.results?.[0]?.[0]?.transcript;
      if (spoken) {
        if (isAgentStreaming) {
          onBargeIn(spoken);
        } else {
          onSendPrompt(spoken);
        }
      }
    };
    recognition.onend = () => setMicActive(false);
    recognition.onerror = () => setMicActive(false);
    recognition.start();
  };

  const pinLength = session?.dtmfBufferLength ?? 0;
  const armedProposal = session?.pendingProposal ?? null;

  return (
    <section className="pane" aria-labelledby="call-console-heading">
      <div className="pane-header">
        <div>
          <h2 id="call-console-heading" className="pane-title">
            Live Voice &amp; DTMF Simulator
          </h2>
          <p className="pane-sub">Direct ConversationRelay WebSocket caller client</p>
        </div>
        <span className={`status-pill ${callConnected ? 'safe' : ''}`}>
          <span className={`live-dot ${callConnected ? '' : 'idle'}`} aria-hidden="true" />
          {callConnected ? `Call active (${session?.activeLang || 'en-US'})` : 'Standby'}
        </span>
      </div>

      <div className="section-block">
        <h3 className="section-heading">Rapid excursion scenarios</h3>
        <div className="scenario-strip">
          <button
            type="button"
            className="scenario-btn"
            disabled={!callConnected}
            title="Query Lot 402, interrupt mid-stream, switch to Lot 408 at 9.6 C"
            onClick={onRunBargeInDrill}
          >
            1. Barge-In Drill
          </button>

          <button
            type="button"
            className="scenario-btn"
            disabled={!callConnected}
            title="Compute MKT budget and arm DTMF firewall for Lot 408"
            onClick={() =>
              onSendPrompt(
                'Lot 408 compressor failed on AYE Tuas, cabin is 9.6 Celsius. Dispatch backup reefer now.'
              )
            }
          >
            2. Arm Lot 408
          </button>

          <button
            type="button"
            className="scenario-btn"
            disabled={!callConnected}
            title="Emit ConversationRelay language control frame"
            onClick={() => onSendPrompt('Switch language to Spanish please.')}
          >
            3. Switch Spanish
          </button>

          <button
            type="button"
            className="scenario-btn"
            disabled={!callConnected}
            title="Emit end frame with JSON handoffData payload"
            onClick={() => onSendPrompt('Connect me to the QA supervisor immediately.')}
          >
            4. Escalate QA
          </button>
        </div>
      </div>

      <div className="section-block">
        <div className="dtmf-header-row">
          <h3 className="section-heading">Conversation transcript</h3>
          <div className="call-controls-row">
            <button
              type="button"
              className={`btn ${voiceTtsEnabled ? 'btn-safe' : ''}`}
              onClick={() => onToggleTts(!voiceTtsEnabled)}
            >
              {voiceTtsEnabled ? 'Audio TTS On' : 'Audio TTS Off'}
            </button>
            <button
              type="button"
              className="btn btn-danger"
              disabled={!callConnected}
              onClick={() => onBargeIn()}
            >
              Interrupt Stream
            </button>
          </div>
        </div>

        <div className="transcript-well" ref={transcriptRef} aria-live="polite">
          {!session || session.transcript.length === 0 ? (
            <p className="empty-note">
              Click Dial Hotline to open a live Twilio ConversationRelay WebSocket session.
            </p>
          ) : (
            session.transcript.map((item) => (
              <div
                key={item.id}
                className={`utterance-row ${item.role} ${item.interrupted ? 'interrupted' : ''}`}
              >
                <div className="utterance-meta">
                  <span className="utterance-role">
                    {item.role === 'caller'
                      ? 'Caller speech'
                      : item.role === 'agent'
                        ? item.interrupted
                          ? 'Agent (interrupted)'
                          : 'ColdChainRelay'
                        : 'Session event'}
                  </span>
                  <span className="utterance-time">{formatClock(item.timestamp)}</span>
                </div>
                <p className="utterance-body">{item.text || '...'}</p>
                {item.interrupted && item.unsentSuffix && (
                  <div className="utterance-cut">Cancelled tail: {item.unsentSuffix}</div>
                )}
              </div>
            ))
          )}
        </div>

        <form className="composer-form" onSubmit={handleSubmit}>
          <input
            type="text"
            className="text-input"
            aria-label="Caller speech prompt"
            placeholder={
              callConnected
                ? 'Speak or type caller utterance (e.g. Lot 219 at 10.2C)'
                : 'Dial Hotline first to send utterances'
            }
            value={draft}
            disabled={!callConnected}
            onChange={(e) => setDraft(e.target.value)}
          />
          <button type="submit" className="btn btn-primary" disabled={!callConnected || !draft.trim()}>
            Send
          </button>
          <button
            type="button"
            className="btn"
            disabled={!callConnected || micActive}
            onClick={handleBrowserMic}
          >
            {micActive ? 'Listening' : 'Mic'}
          </button>
        </form>
      </div>

      <div className="section-block">
        <div className="dtmf-well">
          <div className="dtmf-header-row">
            <h3 className="section-heading">Out-of-band DTMF Keypad</h3>
            <div className="pin-slots" aria-label={`Entered ${pinLength} of 4 PIN digits`}>
              {[0, 1, 2, 3].map((slot) => (
                <span key={slot} className={`pin-slot ${slot < pinLength ? 'filled' : ''}`}>
                  {slot < pinLength ? '*' : ''}
                </span>
              ))}
            </div>
          </div>

          <p className="dtmf-hint">
            {armedProposal ? (
              <>
                Armed: <strong>{armedProposal.lotId}</strong> ({armedProposal.action}). Demo PIN:{' '}
                <span className="mono-code">7429</span> (Mateo Lim) or{' '}
                <span className="mono-code">8814</span> (Dr. Priya Nair).
              </>
            ) : (
              <>
                Press digits <span className="mono-code">7-4-2-9</span> after arming a proposal, or press{' '}
                <span className="mono-code">#</span> anytime for QA transfer.
              </>
            )}
          </p>

          <div className="keypad-grid">
            {KEYPAD_KEYS.map((k) => (
              <button
                key={k.digit}
                type="button"
                className="dtmf-key"
                disabled={!callConnected}
                aria-label={`DTMF ${k.digit}`}
                onClick={() => onSendDtmf(k.digit)}
              >
                <span className="dtmf-digit">{k.digit}</span>
                {k.letters && <span className="dtmf-sub">{k.letters}</span>}
              </button>
            ))}
          </div>

          {!callConnected && (
            <button type="button" className="btn btn-primary" onClick={onDial}>
              Start Live Call
            </button>
          )}
        </div>
      </div>
    </section>
  );
}
