#!/usr/bin/env bash
# ColdChainRelay — 1-Command Twilio Trial / Render Free Docker TLS / ngrok Webhook Setup Helper
# Safe: Does NOT incur paid Twilio charges or store credentials in Git.
set -euo pipefail

PORT="${PORT:-8787}"

echo "=== ColdChainRelay Twilio ConversationRelay Live Hotline Setup ==="
echo ""
echo "[Option A — Recommended: Render Free Docker TLS (Zero ngrok required)]"
echo "1. Push this repo to GitHub and connect it via Render Blueprint (render.yaml)."
echo "2. Render deploys ColdChainRelay in Singapore with automatic HTTPS + WSS TLS and /healthz checks."
echo "3. Optionally set TWILIO_AUTH_TOKEN and ENFORCE_TWILIO_SIGNATURE=true in Render Environment."
echo "4. In Twilio Console -> Active Numbers -> [Your Trial Number] -> Voice Webhook (HTTP POST):"
echo "     https://<your-service>.onrender.com/twiml"
echo "   ColdChainRelay auto-detects wss://<your-service>.onrender.com/ws from RENDER_EXTERNAL_URL / X-Forwarded-Proto."
echo ""
echo "[Option B — Local Machine + ngrok TLS Tunnel]"
echo "1. Copy .env.example to .env and fill TWILIO_AUTH_TOKEN (and optionally OPENAI_API_KEY or GEMINI_API_KEY)."
echo "2. Start a public TLS tunnel in Terminal A:"
echo "     ngrok http ${PORT}"
echo "3. Start ColdChainRelay in Terminal B:"
echo "     PUBLIC_BASE_URL=https://<your-subdomain>.ngrok-free.app ENFORCE_TWILIO_SIGNATURE=true npm run start"
echo "4. Set Twilio Voice Webhook (HTTP POST) to:"
echo "     https://<your-subdomain>.ngrok-free.app/twiml"
echo "5. Dial your Twilio number from any phone and watch the live Operator Console at:"
echo "     http://127.0.0.1:${PORT}/"
