# syntax=docker/dockerfile:1
# Conclave Cloud Worker / Member Node image (`conclave-worker:latest`).
# Lightweight runtime that joins a Conclave Hub (or Managed Cloud Hub) as a compute member.

FROM node:22-bookworm-slim AS build

RUN apt-get update \
 && apt-get install -y --no-install-recommends python3 make g++ \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /opt/conclave
COPY . .

RUN npm ci \
 && npm run build \
 && npm cache clean --force

FROM node:22-bookworm-slim

RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      ca-certificates \
      curl \
      git \
      openssh-client \
      procps \
      python3 \
      ripgrep \
      tmux \
 && rm -rf /var/lib/apt/lists/*

ARG CONCLAVE_RUNTIME_USER=conclave
ARG PUID=1000
ARG PGID=1000
RUN groupadd -g "${PGID}" "${CONCLAVE_RUNTIME_USER}" \
 && useradd -m -u "${PUID}" -g "${PGID}" -s /bin/bash "${CONCLAVE_RUNTIME_USER}"

WORKDIR /opt/conclave
COPY --from=build --chown=${PUID}:${PGID} /opt/conclave/package.json /opt/conclave/package-lock.json ./
COPY --from=build --chown=${PUID}:${PGID} /opt/conclave/node_modules ./node_modules
COPY --from=build --chown=${PUID}:${PGID} /opt/conclave/dist ./dist
COPY --from=build --chown=${PUID}:${PGID} /opt/conclave/config ./config

USER ${CONCLAVE_RUNTIME_USER}

ENV NODE_ENV=production \
    CONCLAVE_HOST=0.0.0.0 \
    CONCLAVE_PORT=3155 \
    CONCLAVE_MEMBER_MODE=1

EXPOSE 3155

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD curl -fsS http://127.0.0.1:3155/api/status || exit 1

CMD ["node", "dist/index.js", "web", "--host", "0.0.0.0", "--port", "3155"]
