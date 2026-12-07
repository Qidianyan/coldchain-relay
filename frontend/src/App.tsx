import { useRelaySession } from './hooks/useRelaySession';
import { HeaderBar } from './components/HeaderBar';
import { CallSimulatorPane } from './components/CallSimulatorPane';
import { ProtocolScopePane } from './components/ProtocolScopePane';
import { SafetyLedgerPane } from './components/SafetyLedgerPane';

export function App() {
  const relay = useRelaySession();

  return (
    <div className="app-shell">
      <HeaderBar
        state={relay.state}
        monitorConnected={relay.monitorConnected}
        callConnected={relay.callConnected}
        onDial={() => relay.dialHotline()}
        onHangup={relay.hangupHotline}
        onReset={() => void relay.resetLedger()}
      />

      {relay.errorBanner && (
        <div role="alert" className="footer-bar">
          <span>Connection notice: {relay.errorBanner}</span>
        </div>
      )}

      <main className="workbench">
        <CallSimulatorPane
          callConnected={relay.callConnected}
          isAgentStreaming={relay.isAgentStreaming}
          voiceTtsEnabled={relay.voiceTtsEnabled}
          onToggleTts={relay.setVoiceTtsEnabled}
          session={relay.activeSession}
          onDial={() => relay.dialHotline()}
          onSendPrompt={relay.sendPrompt}
          onBargeIn={relay.triggerBargeIn}
          onSendDtmf={relay.sendDtmfDigit}
          onRunBargeInDrill={relay.runAutomatedBargeInDrill}
        />

        <ProtocolScopePane
          frames={relay.frames}
          latencies={relay.latencies}
          twimlPreview={relay.state?.twimlPreview ?? ''}
        />

        <SafetyLedgerPane state={relay.state} session={relay.activeSession} />
      </main>

      <footer className="footer-bar">
        <span>ColdChainRelay (Singapore)</span>
        <span>Twilio ConversationRelay WebSocket + SQLite ACID Audit Engine</span>
        <span className="mono-code">
          Provider: {relay.state?.service.llmProvider ?? 'deterministic'}
        </span>
      </footer>
    </div>
  );
}
