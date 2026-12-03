# Predstavitve po razredih — Node + built-in SQLite, no npm dependencies
FROM node:24-alpine

ENV NODE_ENV=production \
    PORT=3000 \
    DB_PATH=/app/data/predstavitve.db \
    TZ=Europe/Ljubljana

WORKDIR /app
COPY package.json server.js ./
COPY src ./src
COPY db ./db
COPY public ./public
# git HEAD + refs, so the app knows its commit (shown on staging); the wildcard lets the build go on without .git
COPY package.json .gi[t] ./.git/

# database lives in /app/data (mount a volume there); run as the unprivileged "node" user
RUN mkdir -p /app/data && chown -R node:node /app/data
USER node
VOLUME ["/app/data"]

EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -qO- http://127.0.0.1:3000/api/meta > /dev/null || exit 1

CMD ["node", "server.js"]
