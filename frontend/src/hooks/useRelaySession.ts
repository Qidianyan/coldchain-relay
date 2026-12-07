import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ApiStateResponse,
  LatencySample,
  SessionSnapshot,
  WireFrameRecord
} from '../types';

function wsOrigin(): string {
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${window.location.host}`;
}

export interface RelayControllerHook {
  state: ApiStateResponse | null;
  monitorConnected: boolean;
  callConnected: boolean;
  isAgentStreaming: boolean;
  voiceTtsEnabled: boolean;
  setVoiceTtsEnabled: (v: boolean) => void;
  activeSession: SessionSnapshot | null;
  frames: WireFrameRecord[];
  latencies: LatencySample[];
  errorBanner: string | null;
  dialHotline: (callerPhone?: string, pacingMs?: number) => void;
  hangupHotline: () => void;
  sendPrompt: (text: string) => void;
  triggerBargeIn: (followUpPrompt?: string) => void;
  sendDtmfDigit: (digit: string) => void;
  runAutomatedBargeInDrill: () => void;
  resetLedger: () => Promise<void>;
  refreshState: () => Promise<void>;
}

export function useRelaySession(): RelayControllerHook {
  const [state, setState] = useState<ApiStateResponse | null>(null);
  const [monitorConnected, setMonitorConnected] = useState(false);
  const [callConnected, setCallConnected] = useState(false);
  const [isAgentStreaming, setIsAgentStreaming] = useState(false);
  const [voiceTtsEnabled, setVoiceTtsEnabled] = useState(false);
  const [activeSession, setActiveSession] = useState<SessionSnapshot | null>(null);
  const [frames, setFrames] = useState<WireFrameRecord[]>([]);
  const [latencies, setLatencies] = useState<LatencySample[]>([]);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);

  const callWsRef = useRef<WebSocket | null>(null);
  const monitorWsRef = useRef<WebSocket | null>(null);
  const activeSessionIdRef = useRef<string | null>(null);
  const spokenBufferRef = useRef<string>('');
  const streamStartEpochRef = useRef<number>(0);
  const voiceTtsRef = useRef<boolean>(false);

  useEffect(() => {
    voiceTtsRef.current = voiceTtsEnabled;
  }, [voiceTtsEnabled]);

  const refreshState = useCallback(async () => {
    try {
      const res = await fetch('/api/state');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as ApiStateResponse;
      setState(data);
      setErrorBanner(null);
      if (data.sessions.length > 0 && !activeSessionIdRef.current) {
        setActiveSession(data.sessions[0]);
      }
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Unable to reach ColdChainRelay API');
    }
  }, []);

  useEffect(() => {
    void refreshState();

    let closed = false;
    let reconnectTimer: number | null = null;

    const connectMonitor = () => {
      if (closed) return;
      const ws = new WebSocket(`${wsOrigin()}/ws/monitor`);
      monitorWsRef.current = ws;

      ws.onopen = () => {
        setMonitorConnected(true);
        setErrorBanner(null);
      };

      ws.onmessage = (evt) => {
        try {
          const parsed = JSON.parse(String(evt.data)) as { event: string; data: unknown };
          if (parsed.event === 'init') {
            const initData = parsed.data as {
              sessions: SessionSnapshot[];
              frames: WireFrameRecord[];
              latencies: LatencySample[];
            };
            setFrames(initData.frames || []);
            setLatencies(initData.latencies || []);
            if (initData.sessions?.length > 0 && !activeSessionIdRef.current) {
              setActiveSession(initData.sessions[0]);
            }
          } else if (parsed.event === 'frame') {
            const frame = parsed.data as WireFrameRecord;
            setFrames((prev) => [...prev.slice(-119), frame]);
          } else if (parsed.event === 'latency') {
            const sample = parsed.data as LatencySample;
            setLatencies((prev) => [...prev.slice(-79), sample]);
            void refreshState();
          } else if (parsed.event === 'session') {
            const snap = parsed.data as SessionSnapshot;
            if (!activeSessionIdRef.current || snap.sessionId === activeSessionIdRef.current) {
              setActiveSession(snap);
            }
          } else if (parsed.event === 'ledger_updated') {
            void refreshState();
          }
        } catch {
          // ignore malformed monitor event
        }
      };

      ws.onclose = () => {
        setMonitorConnected(false);
        if (!closed) {
          reconnectTimer = window.setTimeout(connectMonitor, 1500);
        }
      };
    };

    connectMonitor();

    return () => {
      closed = true;
      if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
      monitorWsRef.current?.close();
      callWsRef.current?.close();
    };
  }, [refreshState]);

  const speakBrowserTts = useCallback((text: string) => {
    if (!voiceTtsRef.current || typeof window === 'undefined' || !('speechSynthesis' in window)) return;
    try {
      window.speechSynthesis.cancel();
      const utter = new SpeechSynthesisUtterance(text);
      utter.rate = 1.06;
      window.speechSynthesis.speak(utter);
    } catch {
      // ignore unavailable browser TTS
    }
  }, []);

  const dialHotline = useCallback(
    (callerPhone = '+6569990408', pacingMs = 45) => {
      if (callWsRef.current && callWsRef.current.readyState === WebSocket.OPEN) {
        callWsRef.current.close();
      }

      const ws = new WebSocket(`${wsOrigin()}/ws`);
      callWsRef.current = ws;

      const sessionId = `VX-SG-${Date.now().toString(36).toUpperCase()}`;
      const callSid = `CA-SG-${Math.random().toString(16).slice(2, 10).toUpperCase()}`;
      activeSessionIdRef.current = sessionId;

      ws.onopen = () => {
        setCallConnected(true);
        setIsAgentStreaming(false);
        spokenBufferRef.current = '';
        ws.send(
          JSON.stringify({
            type: 'setup',
            sessionId,
            callSid,
            from: callerPhone,
            to: '+6569990400',
            direction: 'inbound',
            callerName: 'Mateo Lim',
            customParameters: {
              hubRegion: 'SG-TUAS-01',
              complianceProfile: 'FDA-21CFR11-GDP',
              pacingMs: String(pacingMs)
            }
          })
        );
      };

      ws.onmessage = (evt) => {
        try {
          const msg = JSON.parse(String(evt.data)) as {
            type: string;
            token?: string;
            last?: boolean;
            handoffData?: string;
          };
          if (msg.type === 'text') {
            if (!msg.last) {
              if (!spokenBufferRef.current) {
                streamStartEpochRef.current = Date.now();
              }
              spokenBufferRef.current += msg.token || '';
              setIsAgentStreaming(true);
            } else {
              const completedText = spokenBufferRef.current.trim();
              setIsAgentStreaming(false);
              if (completedText) {
                speakBrowserTts(completedText);
              }
              spokenBufferRef.current = '';
            }
          } else if (msg.type === 'end') {
            setIsAgentStreaming(false);
            spokenBufferRef.current = '';
            if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
              window.speechSynthesis.cancel();
            }
            ws.close();
          }
        } catch {
          // ignore non-JSON frame
        }
      };

      ws.onclose = () => {
        setCallConnected(false);
        setIsAgentStreaming(false);
        spokenBufferRef.current = '';
      };

      ws.onerror = () => {
        setErrorBanner('ConversationRelay WebSocket connection interrupted');
      };
    },
    [speakBrowserTts]
  );

  const hangupHotline = useCallback(() => {
    if (callWsRef.current) {
      callWsRef.current.close();
      callWsRef.current = null;
    }
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
    setCallConnected(false);
    setIsAgentStreaming(false);
  }, []);

  const sendPrompt = useCallback((text: string) => {
    const trimmed = text.trim();
    if (!trimmed) return;
    const ws = callWsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) return;

    spokenBufferRef.current = '';
    ws.send(
      JSON.stringify({
        type: 'prompt',
        voicePrompt: trimmed,
        lang: 'en-US',
        last: true
      })
    );
  }, []);

  const triggerBargeIn = useCallback(
    (followUpPrompt?: string) => {
      const ws = callWsRef.current;
      if (!ws || ws.readyState !== WebSocket.OPEN) return;

      const spokenPrefix = spokenBufferRef.current.trim();
      const durationMs =
        streamStartEpochRef.current > 0 ? Math.max(40, Date.now() - streamStartEpochRef.current) : 420;

      if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
        window.speechSynthesis.cancel();
      }

      ws.send(
        JSON.stringify({
          type: 'interrupt',
          utteranceUntilInterrupt: spokenPrefix || 'Telemetry confirmed for LOT-SG-402',
          durationUntilInterruptMs: durationMs,
          interruptType: 'SPEECH'
        })
      );
      spokenBufferRef.current = '';
      setIsAgentStreaming(false);

      if (followUpPrompt) {
        window.setTimeout(() => {
          sendPrompt(followUpPrompt);
        }, 120);
      }
    },
    [sendPrompt]
  );

  const sendDtmfDigit = useCallback((digit: string) => {
    const ws = callWsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    ws.send(JSON.stringify({ type: 'dtmf', digit }));
  }, []);

  /**
   * Executes a real end-to-end live WebSocket barge-in sequence on /ws:
   * 1. Sends Lot 402 telemetry query
   * 2. Waits 190ms mid-stream while tokens are actively flowing
   * 3. Fires authentic Twilio `interrupt` with exact spoken prefix
   * 4. Immediately sends corrected Lot 408 9.6C compressor fault prompt to arm the DTMF firewall!
   */
  const runAutomatedBargeInDrill = useCallback(() => {
    const ws = callWsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) return;

    sendPrompt('Check current telemetry for Lot 402 on Changi tarmac.');
    window.setTimeout(() => {
      triggerBargeIn(
        'Wait stop, not 402. It is Lot 408 on AYE Tuas corridor and cabin spiked to 9.6 Celsius. Dispatch backup reefer now.'
      );
    }, 190);
  }, [sendPrompt, triggerBargeIn]);

  const resetLedger = useCallback(async () => {
    hangupHotline();
    activeSessionIdRef.current = null;
    setActiveSession(null);
    setFrames([]);
    setLatencies([]);
    await fetch('/api/reset', { method: 'POST' });
    await refreshState();
  }, [hangupHotline, refreshState]);

  return {
    state,
    monitorConnected,
    callConnected,
    isAgentStreaming,
    voiceTtsEnabled,
    setVoiceTtsEnabled,
    activeSession,
    frames,
    latencies,
    errorBanner,
    dialHotline,
    hangupHotline,
    sendPrompt,
    triggerBargeIn,
    sendDtmfDigit,
    runAutomatedBargeInDrill,
    resetLedger,
    refreshState
  };
}
