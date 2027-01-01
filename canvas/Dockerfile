# syntax=docker/dockerfile:1
FROM node:24.22.2-bookworm-slim@sha256:c86ecead9e55a5210ac1727de38a4ca840bf03dcaf34dc9749addbf383b1920c AS base
WORKDIR /app
RUN corepack enable && corepack prepare pnpm@12.4.2 --activate
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./

FROM base AS build
RUN pnpm install --frozen-lockfile --ignore-scripts
COPY nest-cli.json tsconfig.json tsconfig.build.json tsconfig.editor.json ./
COPY src ./src
COPY types ./types
RUN pnpm build

FROM base
RUN pnpm install --prod --frozen-lockfile --ignore-scripts
COPY --from=build /app/dist ./dist
COPY --from=proto glowloom/canvas/runtime.proto ./proto/runtime.proto
COPY --from=backend /usr/local/bin/glowloom /usr/local/bin/glowloom
COPY start-service.mjs canvas-sources.md infinite-canvas.txt ./
USER node
EXPOSE 4402 4410 4411
CMD ["node", "start-service.mjs"]
