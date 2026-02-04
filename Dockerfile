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
FROM oven/bun:1-slim AS production

WORKDIR /app

# Copy package files for runtime dependencies
COPY package.json bun.lock* ./

# Install production dependencies only (for native modules if any)
# Note: Not using --frozen-lockfile to handle potential lockfile version mismatches with Railway's bun version
RUN bun install --production --ignore-scripts

# Copy bundled application from builder stage
COPY --from=builder /app/dist ./dist

# Copy migration files (needed for startup migrations)
COPY --from=builder /app/drizzle ./drizzle
COPY --from=builder /app/scripts ./scripts
COPY --from=builder /app/drizzle.config.ts ./drizzle.config.ts

# Railway uses PORT env var, default to 8080
ENV PORT=8080
EXPOSE 8080

# Start the bundled application
CMD ["bun", "dist/main.js"]
