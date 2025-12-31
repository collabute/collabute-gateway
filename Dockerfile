# Build stage
FROM oven/bun:1 AS builder

WORKDIR /app

# Copy package files
COPY package.json bun.lock* ./

# Install dependencies
RUN bun install --frozen-lockfile

# Copy source code
COPY . .

# Build the application
RUN bun run build

# Production stage
FROM oven/bun:1-slim AS production

WORKDIR /app

# Copy package files and install production dependencies only
COPY package.json bun.lock* ./
RUN bun install --frozen-lockfile --production

# Copy built application from builder stage
COPY --from=builder /app/dist ./dist

# Copy routes configuration
COPY --from=builder /app/src/routing/config/routes.json ./dist/routing/config/routes.json

# Railway uses PORT env var, default to 8080
ENV PORT=8080
EXPOSE 8080

# Start the application
CMD ["bun", "run", "start:prod"]
