# ColdChainRelay

**Sub-400ms Deterministic Biopharma Cold-Chain Excursion Voice Dispatch & DTMF Verification Hotline**  
*Built for the Devpost × Twilio Voice AI Hackathon (`Track 1: The Voice AI Agent`) · Singapore · MIT License*

---

## Why ColdChainRelay?

Every year, **$35 billion** of biologics, insulin, and mRNA vaccines spoil globally due to refrigerated freight thermal excursions. When a reefer compressor fails at 2:14 AM on Singapore's AYE Tuas Corridor, drivers wear thermal gloves in 85 dB cab noise with a **28-minute USP `<1079>` thermal stability budget** before a $420,000 insulin lot must be condemned.

- **Traditional IVR trees** trap drivers in touch-tone queues while biologic cargo degrades past stability limits.
- **Naive LLM voice bots** are legally unusable under **FDA 21 CFR Part 11 / GDP**: ASR mishears lot numbers over diesel noise (`402` vs `408`), mid-sentence barge-ins desynchronize conversation history, and an LLM must **never** mutate a regulated cold-chain ledger from untrusted speech alone.

**ColdChainRelay** pairs **Twilio `<Connect><ConversationRelay>`** full-duplex WebSocket streaming with a **Neuro-Symbolic Deterministic Safety Firewall**, **USP `<1079>` Arrhenius Mean Kinetic Temperature (MKT) physics**, **out-of-band 4-digit DTMF keypad 2FA**, an **allowlisted zero-PCI `handoffData` guard**, and a **SHA-256 hash-chained SQLite ACID ledger**.

---

## System Architecture

```mermaid
flowchart LR
    Caller["Reefer Driver / Tarmac Tech\n(PSTN Phone or Live Browser Client)"] -->|"Voice + DTMF"| Twilio["Twilio Voice\n<Connect><ConversationRelay>\nDeepgram Nova-2 + ElevenLabs"]
    Twilio -->|"POST /twiml\n(X-Twilio-Signature HMAC)"| Server["ColdChainRelay Server\nNode 24 · Fastify + WS"]
    Twilio <-->|"WSS /ws\nsetup | prompt | interrupt | dtmf\ntext | language | end"| Turn["Full-Duplex TurnController\nAbortController (<1ms cancel)\nutteranceUntilInterrupt Sync"]
    Turn -->|"Tier 0 Read-Only"| MKT["USP <1079> Arrhenius\nMKT & Stability Engine"]
    Turn -->|"Tier 1 Write Proposal"| Firewall["Deterministic Safety Firewall\nBlocks Voice & Spoken PIN\n4-Digit DTMF Keypad 2FA"]
    Turn <-->|"Pluggable Streaming"| LLM["Deterministic Engine (Zero-Key)\nor OpenAI / Gemini SSE"]
    Firewall -->|"BEGIN IMMEDIATE ACID"| SQLite["SQLite WAL Ledger (node:sqlite)\nLots + Incidents + SMS Outbox\nSHA-256 21 CFR Part 11 Chain"]
    Firewall -->|"Receipt"| SMS["Twilio Messages REST\n(or Zero-Cost Local Outbox)"]
    Turn -->|"pciGuard -> type: end"| Action["POST /twiml/action\nZero-PCI handoffData -> <Dial> QA"]
    Server -->|"WS /ws/monitor"| UI["Live OKLCH Dispatch Console\nOscilloscope + Wire Inspector + Ledger"]
```

---

## Twilio ConversationRelay Protocol Coverage

| Protocol Primitive | Direction | ColdChainRelay Engineering Implementation |
| :--- | :---: | :--- |
| **`<Connect action><ConversationRelay>`** | Server → Twilio | Explicit `transcriptionProvider="deepgram"`, `speechModel="nova-2-general"`, `ttsProvider="elevenlabs"`, `interruptible="any"`, `dtmfDetection="true"`, cold-chain acoustic `hints`, and `<Parameter>` hub metadata (`/twiml`). |
| **`X-Twilio-Signature` HMAC-SHA1** | Twilio → Server | Constant-time (`crypto.timingSafeEqual`) HMAC-SHA1 verification on both `/twiml` HTTP webhooks and `/ws` WebSocket handshake with automatic reverse-proxy TLS URL reconstruction (`X-Forwarded-Proto`, `X-Forwarded-Host`, RFC 7239 `Forwarded`, `RENDER_EXTERNAL_URL`, `PUBLIC_BASE_URL`). |
| **`setup`** | Twilio → Server | Pre-hydrates driver identity and active shipment lot from E.164 caller metadata (reserved Singapore/Global test numbers only). |
| **`prompt` → streaming `text`** | Bidirectional | Streams first spoken token immediately (`0.31 ms` P95 deterministic, `< 400 ms` SLA) with per-turn `interruptible` (`"dtmf"` on mandatory safety readbacks, `"any"` on nominal telemetry) and `preemptible` control. |
| **`interrupt` (`utteranceUntilInterrupt`)** | Twilio → Server | Fires `AbortController` within **`< 1 ms`** (`0.02 ms` P95) to cancel in-flight token streaming, reconciles exact spoken prefix and `durationUntilInterruptMs` into canonical transcript history, and discards uncommitted drafts. |
| **`dtmf`** | Twilio → Server | Buffers out-of-band 4-digit keypad PIN (`7429` / `8814` / `5036`) verified via constant-time salted SHA-256 hash comparison before SQLite ACID mutation; blocks spoken PIN attempts aloud; `*` clears buffer, `#` triggers immediate QA transfer, 3 wrong PINs auto-lock and escalate. |
| **`language`** | Server → Twilio | Mid-call dynamic TTS + STT language switching (`en-US`, `es-ES`, `zh-CN`, `ja-JP`). |
| **`end` (`handoffData`) → `/twiml/action`** | Bidirectional | Enforces strict allowlisted **zero-PCI & zero-secret sanitization** (`server/src/protocol/pciGuard.ts` strips Luhn PANs, CVVs, expiries, raw PINs, and Twilio SIDs) before emitting `{ type: "end", handoffData }` and returning warm `<Dial>` QA TwiML on `/twiml/action`. |
| **`GET / HEAD /healthz`** | Infra → Server | Readiness probe verifying live SQLite SHA-256 audit chain integrity and active public `wss://` endpoint for Render/Docker health monitoring. |

---

## Quick Start (1-Command Local Zero-Key Mode)

Requires **Node.js >= 22.15** (built and tested on **Node.js 24** using native `node:sqlite`, zero native C++ build dependencies).

```bash
# 1. Install dependencies
npm --prefix server install && npm --prefix frontend install

# 2. Build server & live Swiss telemetry console
npm run build

# 3. Start ColdChainRelay (API, /healthz, /twiml, /ws, /ws/monitor, and UI on :8787)
npm run start
```

Open **http://127.0.0.1:8787** in your browser:
1. Click **Dial Hotline** to establish a live Twilio ConversationRelay WebSocket call to `/ws`.
2. Click **1. Barge-In Drill** to watch a mid-stream `interrupt` cut off a Lot 402 readback, reconcile `utteranceUntilInterrupt` in `< 1 ms`, calculate Lot 408's USP `<1079>` Arrhenius MKT at `9.6°C`, and arm the DTMF Safety Firewall (`LOT-SG-408` remains `IN TRANSIT` — voice-only write blocked).
3. Try typing `"My PIN is 7429."` to confirm spoken PINs are blocked by policy, then punch **`7-4-2-9`** on the tactile DTMF keypad to commit the SQLite ACID transaction, extend the 21 CFR Part 11 SHA-256 hash chain, and emit a structured SMS receipt.
4. Click **3. Switch Spanish** (`language` control frame) and **4. Escalate QA** (zero-PCI `end` + `handoffData` → `/twiml/action`).

---

## Production Cloud Deployment (Zero-ngrok Render Free Docker TLS)

ColdChainRelay ships with a production multi-stage [`Dockerfile`](Dockerfile) (Node 24 non-root container with `/healthz` `HEALTHCHECK`) and a Render Blueprint [`render.yaml`](render.yaml) preconfigured for **Render Singapore**:

```bash
# 1. Connect this repository to Render via Blueprint (render.yaml)
#    Render builds the Docker image and provisions automatic HTTPS + WSS TLS.
# 2. Optional: In Render Environment, add TWILIO_AUTH_TOKEN and set ENFORCE_TWILIO_SIGNATURE=true
#    (and optionally OPENAI_API_KEY or GEMINI_API_KEY for LLM-phrased voice streaming).
# 3. In Twilio Console -> Active Numbers -> [Your Trial Number] -> Voice Webhook (HTTP POST):
#    https://<your-service>.onrender.com/twiml
```

ColdChainRelay automatically derives `wss://<your-service>.onrender.com/ws` and `https://<your-service>.onrender.com/twiml/action` from `RENDER_EXTERNAL_URL` and reverse-proxy `X-Forwarded-Proto` / `X-Forwarded-Host` headers—no localhost or ngrok hacks needed.

For local phone testing with `ngrok`, see [`scripts/twilio_ngrok_setup.sh`](scripts/twilio_ngrok_setup.sh) and [`.env.example`](.env.example).

```bash
# Run production container locally
docker build -t coldchain-relay .
docker run --rm -p 8787:8787 coldchain-relay
```

---

## Verification, Stress Benchmarks & Quality Gates

```bash
# Run unit, zero-PCI guard, reverse-proxy TLS WSS, tamper-detection, full-duplex WS E2E, and 24-call stress suite
OMP_NUM_THREADS=1 npm test
```

Measured locally on Node 24 (`UV_THREADPOOL_SIZE=2`, `--maxWorkers=2`, zero mocks):
- **Automated Test Suite**: `4/4` files, **`13/13` tests PASS** (`1.94 s`)
- **24-Way Concurrent Full-Duplex Stress Test** (24 simultaneous calls, 72 turns, 24 mid-stream barge-ins, 24 ACID DTMF commits, 24 SMS receipts):
  - `TTFT P50`: **`0.08 ms`** · `TTFT P95`: **`0.31 ms`** (SLA `< 400 ms`)
  - `Barge-In Cancel P50`: **`0.01 ms`** · `Barge-In Cancel P95`: **`0.02 ms`** (Target `< 50 ms`)
  - `SHA-256 21 CFR Part 11 Audit Chain`: **`100% VALID`** across all concurrent SQLite WAL transactions
- **Visual & Browser E2E Verification**:
  - `sloplint`: **`0 FAIL / 0 REFLEX / 0 WARN`** across Desktop (`1280×800`, `1440×900`, `1920×1080`) & Mobile (`375×812`)
  - Playwright live WebSocket E2E (`scripts/verify_e2e.py`): `0` console errors, `0` page errors, `0` failed requests, `0` horizontal overflow

---

## License

MIT License — see [`LICENSE`](LICENSE).
