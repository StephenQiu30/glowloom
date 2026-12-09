# syntax=docker/dockerfile:1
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

FROM runtime
USER root
RUN apt-get update && apt-get install -y --no-install-recommends curl socat \
    && rm -rf /var/lib/apt/lists/*
COPY --chmod=755 <<'ENTRYPOINT' /usr/local/bin/glowloom-entrypoint
#!/bin/sh
set -eu
# Bridge the private Compose HTTP port to the API's required loopback listener.
socat TCP-LISTEN:8080,bind=0.0.0.0,reuseaddr,fork TCP:127.0.0.1:18080 &
exec /usr/local/bin/glowloom "$@"
ENTRYPOINT
USER 65532:65532
ENTRYPOINT ["/usr/local/bin/glowloom-entrypoint"]
