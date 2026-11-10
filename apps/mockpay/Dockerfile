# syntax=docker/dockerfile:1
# Build context = repository root:  docker build -f apps/mockpay/Dockerfile .
# MockPay is a standalone simulator: no workspace package dependencies, no database, no broker.
ARG SERVICE=mockpay

FROM node:24-alpine AS build
ARG SERVICE
ENV CI=true
RUN npm install -g pnpm@12.18.0
WORKDIR /repo

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY apps/${SERVICE}/package.json apps/${SERVICE}/
RUN pnpm install --frozen-lockfile --filter "@rd/${SERVICE}..."

COPY apps/${SERVICE} apps/${SERVICE}
RUN pnpm --filter "@rd/${SERVICE}" build \
 && pnpm --filter "@rd/${SERVICE}" --prod deploy /out

FROM node:24-alpine AS runtime
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build --chown=node:node /out /app
USER node
HEALTHCHECK --interval=10s --timeout=3s --start-period=10s --retries=5 \
  CMD wget -qO- "http://127.0.0.1:${HTTP_PORT:-3060}/health" >/dev/null || exit 1
CMD ["node", "dist/main.js"]
