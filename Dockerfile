# The app and the service at one address, plus the Telegram bot when TELEGRAM_BOT_TOKEN
# is set. It makes its own testnet keys on first start and keeps them, with its records,
# in /app/.corridor. Mount a volume there.
#
#   docker build -t corridor . && docker run -p 8787:8787 -v corridor:/app/.corridor corridor
FROM node:22-slim AS packages
WORKDIR /app
COPY package.json package-lock.json ./
COPY sdk/package.json sdk/
COPY cli/package.json cli/
COPY service/package.json service/
COPY mcp/package.json mcp/
COPY telegram/package.json telegram/
COPY web/package.json web/

FROM packages AS web
RUN npm ci
COPY deployments.json ./
COPY sdk sdk
COPY web web
# Where people will open the app, for link previews.
ARG SITE_URL=
RUN VITE_SERVICE_URL=/ VITE_SITE_URL=$SITE_URL npm run build -w web

FROM packages
RUN npm ci --omit=dev -w sdk -w cli -w service -w telegram && npm cache clean --force
COPY deployments.json ./
COPY sdk/src sdk/src
COPY cli/src cli/src
COPY service/src service/src
COPY telegram/src telegram/src
COPY scripts/container.mjs scripts/
COPY --from=web /app/web/dist web/dist
RUN mkdir .corridor && chown node .corridor
USER node
EXPOSE 8787
CMD ["node", "scripts/container.mjs"]
