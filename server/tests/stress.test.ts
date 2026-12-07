import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { createColdChainServer, ColdChainServerContext } from '../src/app.js';
import { ConversationRelayOutboundMessage } from '../src/protocol/types.js';

function runConcurrentCall(wsUrl: string, idx: number): Promise<{ callSid: string; completed: boolean }> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    const callSid = `CA-STRESS-${String(idx).padStart(3, '0')}`;
    const lots = ['408', '402', '219', '774'];
    const targetLot = lots[idx % lots.length];
    let stage: 'probe' | 'excursion' | 'dtmf' | 'done' = 'probe';
    let probeTokens = 0;

    const timer = setTimeout(() => {
      ws.close();
      reject(new Error(`Call ${callSid} timed out in stage ${stage}`));
    }, 15000);

    ws.on('open', () => {
      ws.send(
        JSON.stringify({
          type: 'setup',
          sessionId: `VX-STRESS-${idx}`,
          callSid,
          from: `+656999${String(1000 + idx)}`,
          to: '+6569990400',
          customParameters: { pacingMs: '6' }
        })
      );
      ws.send(
        JSON.stringify({
          type: 'prompt',
          voicePrompt: `Lookup telemetry for Lot ${targetLot}`,
          lang: 'en-US',
          last: true
        })
      );
    });

    ws.on('message', (raw) => {
      const msg = JSON.parse(raw.toString('utf8')) as ConversationRelayOutboundMessage;
      if (stage === 'probe' && msg.type === 'text' && !msg.last) {
        probeTokens += 1;
        if (probeTokens === 2) {
          stage = 'excursion';
          ws.send(
            JSON.stringify({
              type: 'interrupt',
              utteranceUntilInterrupt: msg.token,
              durationUntilInterruptMs: 240,
              interruptType: 'SPEECH'
            })
          );
          ws.send(
            JSON.stringify({
              type: 'prompt',
              voicePrompt: `Lot ${targetLot} cabin spiked to 9.8 Celsius, dispatch backup reefer now`,
              lang: 'en-US',
              last: true
            })
          );
        }
      } else if (stage === 'excursion' && msg.type === 'text' && msg.last) {
        stage = 'dtmf';
        for (const digit of ['7', '4', '2', '9']) {
          ws.send(JSON.stringify({ type: 'dtmf', digit }));
        }
      } else if (stage === 'dtmf' && msg.type === 'text' && msg.last) {
        stage = 'done';
        clearTimeout(timer);
        ws.close();
        resolve({ callSid, completed: true });
      }
    });

    ws.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

describe('Concurrent Full-Duplex Barge-In & SQLite ACID Stress Benchmark', () => {
  const contexts: ColdChainServerContext[] = [];
  const tmpDirs: string[] = [];

  afterEach(async () => {
    while (contexts.length > 0) {
      await contexts.pop()?.closeAll();
    }
    while (tmpDirs.length > 0) {
      fs.rmSync(tmpDirs.pop()!, { recursive: true, force: true });
    }
  });

  it('handles 24 simultaneous ConversationRelay calls with mid-stream interrupts and ACID DTMF commits within SLA', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'coldchain-stress-'));
    tmpDirs.push(dir);
    const ctx = await createColdChainServer({
      sqliteDbPath: path.join(dir, 'stress.db'),
      tokenPacingMs: 6
    });
    contexts.push(ctx);
    const addr = await ctx.app.listen({ port: 0, host: '127.0.0.1' });
    const port = new URL(addr).port;
    const wsUrl = `ws://127.0.0.1:${port}/ws`;

    const concurrency = 24;
    const results = await Promise.all(
      Array.from({ length: concurrency }, (_, i) => runConcurrentCall(wsUrl, i))
    );

    expect(results.every((r) => r.completed)).toBe(true);

    const summary = ctx.hub.computeLatencySummary();
    console.log('[STRESS_BENCHMARK]', JSON.stringify({ concurrency, ...summary }));

    expect(summary.totalTurns).toBeGreaterThanOrEqual(concurrency * 2);
    expect(summary.totalInterrupts).toBe(concurrency);
    expect(summary.ttftP95Ms).toBeLessThan(400);
    expect(summary.bargeInP95Ms).toBeLessThan(50);

    const incidents = ctx.ledger.listIncidents(50);
    expect(incidents.length).toBe(concurrency);
    expect(ctx.ledger.listSmsOutbox(50).length).toBe(concurrency);

    const audit = ctx.ledger.verifyAuditChain();
    expect(audit.valid).toBe(true);
    expect(audit.brokenAtSeq).toBeNull();
  });
});
