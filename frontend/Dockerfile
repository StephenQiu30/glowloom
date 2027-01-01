# syntax=docker/dockerfile:1
FROM node:24.22.2-bookworm-slim@sha256:c86ecead9e55a5210ac1727de38a4ca840bf03dcaf34dc9749addbf383b1920c AS base
ENV PNPM_HOME=/pnpm PATH="/pnpm:$PATH" NEXT_TELEMETRY_DISABLED=1
RUN corepack enable && corepack prepare pnpm@12.4.2 --activate
WORKDIR /app

FROM base AS collaboration
WORKDIR /canvas
COPY canvas/package.json canvas/pnpm-lock.yaml canvas/pnpm-workspace.yaml canvas/nest-cli.json canvas/tsconfig.json canvas/tsconfig.build.json canvas/tsconfig.editor.json ./
RUN pnpm install --frozen-lockfile --ignore-scripts
COPY canvas/src ./src
COPY canvas/types ./types
RUN pnpm build

FROM base AS deps
COPY frontend/package.json frontend/pnpm-lock.yaml frontend/pnpm-workspace.yaml ./
COPY canvas/package.json canvas/canvas-sources.md canvas/infinite-canvas.txt /canvas/
COPY --from=collaboration /canvas/dist /canvas/dist
COPY --from=collaboration /canvas/types /canvas/types
RUN pnpm install --frozen-lockfile

FROM base AS build
# Next persists external Upgrade rewrites in its build manifest.
ARG GLOWLOOM_BACKEND_ORIGIN
ENV GLOWLOOM_CONTAINER_BUILD=1 NODE_OPTIONS=--max-old-space-size=2560 RAYON_NUM_THREADS=2
COPY --from=deps /app/node_modules ./node_modules
COPY --from=deps /canvas /canvas
COPY frontend/ .
# Type checking includes the test that compares the frontend and backend catalogs.
COPY backend/internal/creation/prompt/domain/cinema_catalog.json /backend/internal/creation/prompt/domain/cinema_catalog.json
# Keep the build-only heap limit out of the production runtime.
RUN test -n "$GLOWLOOM_BACKEND_ORIGIN" \
    && node node_modules/next/dist/bin/next build --webpack

FROM node:24.22.2-bookworm-slim@sha256:c86ecead9e55a5210ac1727de38a4ca840bf03dcaf34dc9749addbf383b1920c
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 HOSTNAME=0.0.0.0 PORT=3000
WORKDIR /app
COPY --from=build --chown=node:node /app/.next/standalone ./
COPY --from=build --chown=node:node /app/.next/static ./.next/static
COPY --from=build --chown=node:node /app/public ./public
USER node
EXPOSE 3000
CMD ["node", "server.js"]
