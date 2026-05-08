# Build stage
FROM oven/bun:1 AS builder

WORKDIR /app

# Copy package files
COPY package.json bun.lock* ./

# Install dependencies (need all deps for webpack build)
# Note: Not using --frozen-lockfile to handle lockfile version differences between local bun and Railway's bun
RUN bun install

# Copy source code and config files
COPY . .

# Build the application (webpack bundles everything)
RUN bun run build

# Production stage
#
# Keep Bun available for Railway's pre-deploy migration command, but run the
# compiled Nest app with Node. Bun's Node-compatible HTTP upgrade streams have
# proven unreliable for proxying Socket.IO/WebSocket traffic in Railway prod.
FROM node:20-slim AS production

WORKDIR /app

# Railway still runs `bun run migrate:deploy` before starting the service.
COPY --from=builder /usr/local/bin/bun /usr/local/bin/bun

# Copy package files
COPY package.json bun.lock* ./

# Copy node_modules from builder stage (avoids lockfile issues with --production)
COPY --from=builder /app/node_modules ./node_modules

# Copy bundled application from builder stage
COPY --from=builder /app/dist ./dist

# Copy migration files (needed for startup migrations)
COPY --from=builder /app/drizzle ./drizzle
COPY --from=builder /app/scripts ./scripts
RUN chmod +x /app/scripts/start.sh
COPY --from=builder /app/drizzle.config.ts ./drizzle.config.ts

# Railway uses PORT env var, default to 8080
ENV PORT=8080
EXPOSE 8080

# Start the bundled application with migrations
# Railway's startCommand in railway.json will override this if specified
CMD ["bun", "run", "start:prod"]
