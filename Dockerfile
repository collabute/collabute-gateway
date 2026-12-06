# Build stage
FROM node:24-slim AS builder

RUN corepack enable

WORKDIR /app

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY vendor/braces vendor/braces
COPY vendor/sprintf-js-1.1.4.tgz vendor/sprintf-js-1.1.4.tgz
COPY vendor/deepmerge-4.3.2.tgz vendor/deepmerge-4.3.2.tgz
COPY patches patches

RUN pnpm install --frozen-lockfile

COPY . .

RUN pnpm run build

# Production stage — Node only (no Bun runtime)
FROM node:24-slim AS production

RUN corepack enable

WORKDIR /app

COPY --chown=node:node package.json pnpm-lock.yaml ./

COPY --chown=node:node --from=builder /app/node_modules ./node_modules
COPY --chown=node:node --from=builder /app/dist ./dist
COPY --chown=node:node --from=builder /app/drizzle ./drizzle
COPY --chown=node:node --from=builder /app/scripts ./scripts
RUN chmod +x /app/scripts/start.sh
COPY --chown=node:node --from=builder /app/drizzle.config.ts ./drizzle.config.ts

ENV PORT=8080
ENV NODE_ENV=production

EXPOSE 8080

USER node

CMD ["pnpm", "run", "start:prod"]
