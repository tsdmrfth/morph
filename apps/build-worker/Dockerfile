FROM node:24.22.2-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends git ca-certificates docker.io \
    && rm -rf /var/lib/apt/lists/* && npm install -g pnpm@11.6.0
WORKDIR /worker
COPY --chown=node:node . .
RUN pnpm install --frozen-lockfile --ignore-scripts
RUN mkdir /staging && chown node:node /staging
USER node
# Trusted controller only. The separate runner image never receives its Docker
# endpoint, repository mount, credentials or HOME. Shared staging must use the
# same absolute path on the controller and Docker host.
ENV MORPH_REPO=/sources MORPH_RUNNER_TMP=/staging
CMD ["node", "apps/build-worker/src/index.ts", "poll"]
