# syntax=docker/dockerfile:1
# Build context = repository root:  docker build -f apps/web/Dockerfile .
# BACKEND_URL (the gateway) is baked into the Next rewrites at build time.
FROM node:24-alpine AS build
ARG BACKEND_URL=http://gateway:3000
ENV CI=true NEXT_TELEMETRY_DISABLED=1 BACKEND_URL=${BACKEND_URL}
RUN npm install -g pnpm@12.18.0
WORKDIR /repo

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY apps/web/package.json apps/web/
RUN pnpm install --frozen-lockfile --filter "@rd/web..."

COPY apps/web apps/web
RUN pnpm --filter "@rd/web" build

FROM node:24-alpine AS runtime
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 PORT=3001 HOSTNAME=0.0.0.0
WORKDIR /app
COPY --from=build --chown=node:node /repo/apps/web/.next/standalone ./
COPY --from=build --chown=node:node /repo/apps/web/.next/static ./apps/web/.next/static
COPY --from=build --chown=node:node /repo/apps/web/public ./apps/web/public
USER node
EXPOSE 3001
HEALTHCHECK --interval=10s --timeout=3s --start-period=20s --retries=5 \
  CMD wget -qO- "http://127.0.0.1:3001/" >/dev/null || exit 1
CMD ["node", "apps/web/server.js"]
