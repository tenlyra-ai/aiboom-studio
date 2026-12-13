# aiboom-studio · zero runtime dependencies, so no npm install step is needed.
FROM node:22-alpine

ENV NODE_ENV=production \
    AIBOOM_DATA_DIR=/data \
    AIBOOM_STUDIO_PORT=4310 \
    AIBOOM_ALLOW_LAN=1 \
    AIBOOM_NO_OPEN=1

WORKDIR /app

COPY --chown=root:root package.json LICENSE README.md README.ru.md ./
COPY --chown=root:root bin ./bin
COPY --chown=root:root src ./src
COPY --chown=root:root public ./public

RUN mkdir -p /data && chown node:node /data && chmod 700 /data

USER node

EXPOSE 4310
VOLUME ["/data"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -q -T 3 -O /dev/null "http://127.0.0.1:${AIBOOM_STUDIO_PORT}/api/health" || exit 1

CMD ["node", "bin/aiboom-studio.js", "--no-open"]
