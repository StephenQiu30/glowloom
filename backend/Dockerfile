# syntax=docker/dockerfile:1
FROM golang:1.26.11-bookworm AS dev
ARG GOPROXY="https://goproxy.cn,direct"
ENV CGO_ENABLED=0 GOMAXPROCS=2 GOCACHE=/go/build-cache GOPROXY=${GOPROXY}
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg curl socat \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY . .
# Build the mounted source on every start; never fall back to an image binary.
# The entrypoint lives outside /src, which Compose mounts read-only.
COPY --chmod=755 <<'ENTRYPOINT' /usr/local/bin/glowloom-dev-entrypoint
#!/bin/sh
set -eu
# Optional private settings for this existing local container; explicit env wins.
if [ "${GLOWLOOM_ENV_FILE+x}" != x ] && [ -r /run/secrets/identity-runtime.env ]; then
  export GLOWLOOM_ENV_FILE=/run/secrets/identity-runtime.env
fi
mkdir -p /tmp/glowloom-dev
printf '%s\n' '[glowloom-dev] Building current source in /src...' >&2
if ! go build -mod=readonly -p 2 -o /tmp/glowloom-dev/glowloom ./cmd/glowloom; then
  printf '%s\n' '[glowloom-dev] Build failed; application was not started. Fix the source and restart.' >&2
  exit 1
fi
for port in ${GLOWLOOM_HOST_SERVICE_PORTS-5432 6379 9000 9092}; do
  case "$port" in
    ''|*[!0-9]*) echo "Invalid host service port" >&2; exit 1 ;;
  esac
  socat "TCP-LISTEN:$port,bind=127.0.0.1,reuseaddr,fork" "TCP:host.docker.internal:$port" &
done
if [ "${GLOWLOOM_DEV_API_PROXY-false}" = "true" ]; then
  socat TCP-LISTEN:18080,bind=0.0.0.0,reuseaddr,fork TCP:127.0.0.1:8080 &
fi
printf '%s\n' '[glowloom-dev] Build succeeded; starting current source.' >&2
exec /tmp/glowloom-dev/glowloom "$@"
ENTRYPOINT
ENTRYPOINT ["/usr/local/bin/glowloom-dev-entrypoint"]
CMD ["--role=all"]

FROM golang:1.26.11-alpine AS build
ARG GOPROXY="https://goproxy.cn,direct"
ENV GOPROXY=${GOPROXY}
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY . .
RUN --mount=type=cache,target=/root/.cache/go-build \
    CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /out/glowloom ./cmd/glowloom

FROM debian:12-slim AS runtime
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates ffmpeg \
    && rm -rf /var/lib/apt/lists/* \
    && mkdir -p /work \
    && chown 65532:65532 /work
COPY --from=build /out/glowloom /usr/local/bin/glowloom
COPY internal/media/adapter/gltf/schema/COPYING.adoc internal/media/adapter/gltf/schema/LICENSE.adoc internal/media/adapter/gltf/schema/PROVENANCE.md /usr/share/glowloom/licenses/gltf/
COPY internal/media/adapter/gltf/schema/LICENSES/ /usr/share/glowloom/licenses/gltf/LICENSES/
COPY internal/media/mediatool/adapter/ffmpeg/fonts/OFL.txt internal/media/mediatool/adapter/ffmpeg/fonts/PROVENANCE.md /usr/share/glowloom/licenses/noto-cjk/
ENV TMPDIR=/work
USER 65532:65532
EXPOSE 8080 8081 8082
ENTRYPOINT ["/usr/local/bin/glowloom"]
CMD ["--role=all"]

# Compose reuses middleware on the Docker host. Keep the port bridges in the
# application container and run the build-stage binary without a source mount.
FROM runtime AS compose
USER root
RUN apt-get update && apt-get install -y --no-install-recommends curl socat \
    && rm -rf /var/lib/apt/lists/*
COPY --chmod=755 <<'ENTRYPOINT' /usr/local/bin/glowloom-compose-entrypoint
#!/bin/sh
set -eu
for port in ${GLOWLOOM_HOST_SERVICE_PORTS-5432 6379 9092}; do
  case "$port" in
    ''|*[!0-9]*) echo "Invalid host service port" >&2; exit 1 ;;
  esac
  socat "TCP-LISTEN:$port,bind=127.0.0.1,reuseaddr,fork" "TCP:host.docker.internal:$port" &
done
# Only the API role needs a network bridge to its protected loopback listener.
if [ "${GLOWLOOM_COMPOSE_API_PROXY-true}" = "true" ]; then
  socat TCP-LISTEN:18080,bind=0.0.0.0,reuseaddr,fork TCP:127.0.0.1:8080 &
fi
exec /usr/local/bin/glowloom "$@"
ENTRYPOINT
USER 65532:65532
EXPOSE 18080
ENTRYPOINT ["/usr/local/bin/glowloom-compose-entrypoint"]
CMD ["--role=all"]

FROM runtime AS production
USER root
RUN apt-get update && apt-get install -y --no-install-recommends curl \
    && rm -rf /var/lib/apt/lists/*
USER 65532:65532
