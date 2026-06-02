# Build stage
FROM node:24-slim AS builder

RUN corepack enable

WORKDIR /app

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./

RUN pnpm install --frozen-lockfile

COPY . .

RUN pnpm run build

# Production stage — Node only (no Bun runtime)
FROM node:24-slim AS production

RUN corepack enable

WORKDIR /app

COPY package.json pnpm-lock.yaml ./

COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/dist ./dist
COPY --from=builder /app/drizzle ./drizzle
COPY --from=builder /app/scripts ./scripts
RUN chmod +x /app/scripts/start.sh
COPY --from=builder /app/drizzle.config.ts ./drizzle.config.ts

ENV PORT=8080
ENV NODE_ENV=production

EXPOSE 8080

CMD ["pnpm", "run", "start:prod"]
