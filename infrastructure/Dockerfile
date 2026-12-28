# syntax=docker/dockerfile:1
FROM node:22-bookworm-slim AS web
WORKDIR /web
COPY applications/agrippa-web/package.json applications/agrippa-web/package-lock.json ./
RUN npm ci
COPY applications/agrippa-web/index.html applications/agrippa-web/tsconfig.json applications/agrippa-web/vite.config.ts ./
COPY applications/agrippa-web/src ./src
RUN npm run build && npm prune --omit=dev

FROM node:22-bookworm-slim AS runtime
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates git libssl3 python3-venv \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /opt/agrippa
COPY applications/document_processor/requirements.txt ./applications/document_processor/
RUN python3 -m venv /opt/document-python \
    && /opt/document-python/bin/python -m pip install --no-cache-dir -r applications/document_processor/requirements.txt
COPY applications/document_processor/parse.py ./applications/document_processor/
COPY applications/plan_optimizer/requirements.txt ./applications/plan_optimizer/
RUN python3 -m venv /opt/planning-python \
    && /opt/planning-python/bin/python -m pip install --no-cache-dir -r applications/plan_optimizer/requirements.txt
COPY applications/plan_optimizer/solve.py ./applications/plan_optimizer/
COPY --from=web /web/dist ./applications/agrippa-web/dist
COPY --from=web /web/node_modules ./applications/agrippa-web/node_modules
COPY applications/agrippa-web/server ./applications/agrippa-web/server
RUN mkdir -p /data && chown node:node /data
ENV AGRIPPA_RUNTIME=aws-dev \
    AGRIPPA_CODEX_BIN=/usr/local/bin/codex \
    AGRIPPA_DOCUMENT_PYTHON=/opt/document-python/bin/python \
    AGRIPPA_PLAN_PYTHON=/opt/planning-python/bin/python \
    AGRIPPA_AGENT_PORT=8781 \
    AGRIPPA_DATA_DIR=/data \
    AGRIPPA_MODEL_PROVIDER=bedrock
WORKDIR /opt/agrippa/applications/agrippa-web
USER node
EXPOSE 8781

FROM runtime AS hosted
COPY infrastructure/.build/codex /usr/local/bin/codex
COPY infrastructure/.build/codex-revision /opt/agrippa/codex-revision
RUN /usr/local/bin/codex --version
CMD ["node", "server/local.mjs"]
