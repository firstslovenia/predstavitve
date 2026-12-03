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
# The commit being built (shown on staging): Portainer's clone has no .git and the Docker host has no git, so ask
# GitHub for the branch's head at build time (ADD from a URL is fetched on every build)
ARG COMMIT_REF=release
ADD --chmod=644 https://api.github.com/repos/firstslovenia/predstavitve/commits/${COMMIT_REF} ./commit.json

# database lives in /app/data (mount a volume there); run as the unprivileged "node" user
RUN mkdir -p /app/data && chown -R node:node /app/data
USER node
VOLUME ["/app/data"]

EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -qO- http://127.0.0.1:3000/api/meta > /dev/null || exit 1

CMD ["node", "server.js"]
