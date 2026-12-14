# syntax=docker/dockerfile:1
FROM node:24.22.2-bookworm-slim@sha256:c86ecead9e55a5210ac1727de38a4ca840bf03dcaf34dc9749addbf383b1920c AS build
WORKDIR /app
RUN corepack enable && corepack prepare pnpm@12.4.2 --activate
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile
COPY tsconfig.json tsconfig.build.json prisma.config.ts ./
COPY prisma ./prisma
COPY src ./src
RUN pnpm build && pnpm prune --prod --ignore-scripts

FROM node:24.22.2-bookworm-slim@sha256:c86ecead9e55a5210ac1727de38a4ca840bf03dcaf34dc9749addbf383b1920c AS runtime
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build --chown=node:node /app/package.json ./package.json
COPY --from=build --chown=node:node /app/pnpm-lock.yaml ./pnpm-lock.yaml
COPY --from=build --chown=node:node /app/dist ./dist
COPY --from=build --chown=node:node /app/node_modules ./node_modules
COPY --from=proto --chown=node:node glowloom/agent/runtime.proto ./proto/runtime.proto
COPY --chown=node:node resources/skills ./resources/skills
RUN install -d -o root -g node -m 0750 /run/secrets/temporal \
    && touch /run/secrets/temporal/ca.pem \
      /run/secrets/temporal/client.crt /run/secrets/temporal/client.key \
    && chown root:node /run/secrets/temporal/ca.pem \
      /run/secrets/temporal/client.crt /run/secrets/temporal/client.key \
    && chmod 0440 /run/secrets/temporal/ca.pem \
      /run/secrets/temporal/client.crt /run/secrets/temporal/client.key
USER node
EXPOSE 4401 4402
CMD ["node", "--enable-source-maps", "dist/src/main.js"]
