FROM node:24.22.2-bookworm-slim
RUN npm install -g pnpm@11.6.0 \
    && mkdir /work && chown node:node /work
COPY execute.mjs /runner/execute.mjs
LABEL dev.morph.build-runner="1"
USER 1000:1000
WORKDIR /work
ENTRYPOINT ["node", "/runner/execute.mjs"]
