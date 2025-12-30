# Base stage - Install dependencies
FROM oven/bun:1 AS base
WORKDIR /app

# Copy package files
COPY package.json bun.lockb* ./

# Dependencies stage - Install all dependencies
FROM base AS deps
RUN bun install --frozen-lockfile

# Build stage - Build the application
FROM base AS build
COPY --from=deps /app/node_modules ./node_modules
COPY . .

# Build the NestJS application
RUN bun run build

# Production dependencies stage - Install only production dependencies
FROM base AS prod-deps
RUN bun install --frozen-lockfile --production

# Production stage - Run the application
FROM oven/bun:1-slim AS production
WORKDIR /app

# Create non-root user for security
RUN addgroup --system --gid 1001 nodejs && \
    adduser --system --uid 1001 nestjs

# Copy necessary files from build stage
COPY --from=build --chown=nestjs:nodejs /app/dist ./dist
COPY --from=prod-deps --chown=nestjs:nodejs /app/node_modules ./node_modules
COPY --from=build --chown=nestjs:nodejs /app/package.json ./package.json

# Switch to non-root user
USER nestjs

# Expose the application port (adjust if needed)
EXPOSE 3000

# Health check
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
  CMD bun run -e 'fetch("http://localhost:3000/healthz").then(r => r.ok ? process.exit(0) : process.exit(1)).catch(() => process.exit(1))'

# Start the application
CMD ["bun", "run", "start:prod"]
