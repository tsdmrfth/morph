FROM node:24.22.2-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends git ca-certificates \
    && rm -rf /var/lib/apt/lists/* && npm install -g pnpm@11.6.0
WORKDIR /worker
COPY --chown=node:node . .
RUN pnpm install --frozen-lockfile --ignore-scripts
USER node
ENV MORPH_REPO=/sources
CMD ["node", "apps/build-worker/src/index.ts", "poll"]
