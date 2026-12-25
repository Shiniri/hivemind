FROM oven/bun:1.4 AS base
WORKDIR /app
COPY package.json bun.lock ./

# Used by docker-compose.prod.yml: no dev dependencies, no hot reload, not root.
FROM base AS prod
ENV NODE_ENV=production
RUN bun install --frozen-lockfile --production
COPY tsconfig.json ./
COPY drizzle ./drizzle
COPY src ./src
USER bun
EXPOSE 3000
CMD ["bun", "src/index.ts"]

# Last stage = default target, used by docker-compose.yml.
FROM base AS dev
RUN bun install --frozen-lockfile
COPY . .
EXPOSE 3000
CMD ["bun", "run", "dev"]
