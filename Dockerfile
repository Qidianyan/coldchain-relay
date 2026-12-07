# syntax=docker/dockerfile:1
# ColdChainRelay — Production Multi-Stage Docker Image (Node 24 + built-in node:sqlite)
# Deploy seamlessly on Render Free Docker TLS, Cloud Run, Fly.io, or local Docker.

FROM node:24-slim AS builder
WORKDIR /app

COPY package.json ./
COPY server/package.json server/package-lock.json ./server/
COPY frontend/package.json frontend/package-lock.json ./frontend/

RUN npm --prefix server ci --no-audit --no-fund \
  && npm --prefix frontend ci --no-audit --no-fund

COPY server/tsconfig.json ./server/
COPY server/src ./server/src
COPY frontend/index.html frontend/tsconfig.json frontend/vite.config.ts ./frontend/
COPY frontend/src ./frontend/src

RUN npm --prefix server run build \
  && npm --prefix frontend run build

FROM node:24-slim AS runtime
WORKDIR /app

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=8787 \
    UV_THREADPOOL_SIZE=2 \
    SQLITE_DB_PATH=/app/data/coldchain.db \
    LLM_PROVIDER=deterministic \
    ENFORCE_TWILIO_SIGNATURE=false \
    TWILIO_SEND_LIVE_SMS=false

COPY package.json ./
COPY server/package.json server/package-lock.json ./server/

RUN npm --prefix server ci --omit=dev --no-audit --no-fund \
  && mkdir -p /app/data \
  && chown -R node:node /app

COPY --from=builder --chown=node:node /app/server/dist ./server/dist
COPY --from=builder --chown=node:node /app/frontend/dist ./frontend/dist

USER node
EXPOSE 8787

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 8787) + '/healthz').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "server/dist/index.js"]
