# syntax=docker/dockerfile:1
# Build context = repository root:  docker build -f apps/notification/Dockerfile .
ARG SERVICE=notification

FROM node:24-alpine AS build
ARG SERVICE
ENV CI=true
RUN npm install -g pnpm@12.18.0
WORKDIR /repo

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY packages/proto/package.json packages/proto/
COPY packages/contracts/package.json packages/contracts/
COPY packages/service-kit/package.json packages/service-kit/
COPY apps/${SERVICE}/package.json apps/${SERVICE}/
RUN pnpm install --frozen-lockfile --filter "@rd/${SERVICE}..."

COPY packages packages
COPY apps/${SERVICE} apps/${SERVICE}
RUN pnpm --filter "@rd/${SERVICE}^..." build \
 && pnpm --filter "@rd/${SERVICE}" build \
 && pnpm --filter "@rd/${SERVICE}" --prod deploy /out

# one-shot migrate job (Compose: build.target: migrate, env MIGRATE_DATABASE_URL = owner role)
FROM build AS migrate
ARG SERVICE
WORKDIR /repo/apps/${SERVICE}
USER node
CMD ["sh", "-c", "pnpm run db:deploy"]

FROM node:24-alpine AS runtime
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build --chown=node:node /out /app
USER node
HEALTHCHECK --interval=10s --timeout=3s --start-period=20s --retries=5 \
  CMD wget -qO- "http://127.0.0.1:${HTTP_PORT}/health" >/dev/null || exit 1
CMD ["node", "dist/main.js"]
