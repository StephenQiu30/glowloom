# syntax=docker/dockerfile:1
FROM node:24.21.0-bookworm-slim AS base
WORKDIR /app
RUN corepack enable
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
