import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { adminRedirects } from "./src/components/layout/routes";
import type { NextConfig } from "next";
import {
  getBackendOrigin,
  getCanvasLiveOrigin,
} from "./src/server/backend-origin";

const yjsBrowserEntry = join(
  dirname(createRequire(import.meta.url).resolve("yjs/package.json")),
  "dist/yjs.mjs",
);

const nextConfig: NextConfig = {
  output: "standalone",
  transpilePackages: ["@glowloom/canvas"],
  poweredByHeader: false,
  experimental: {
    ...(process.env.GLOWLOOM_CONTAINER_BUILD === "1"
      ? { cpus: 1, webpackMemoryOptimizations: true }
      : {}),
  },
  devIndicators: false,
  // Native launch capabilities are short-lived secrets; do not log their query.
  logging: {
    incomingRequests: {
      ignore: [/^(?:https?:\/\/[^/]+)?\/api\/mediaexports\/launch(?:\/|\?|$)/],
    },
  },
  // Yjs constructor identity must match between Canvas and collaborative editors.
  turbopack: {
    resolveAlias: {
      yjs: { browser: "./node_modules/yjs/dist/yjs.mjs" },
      "@public/*": "./public/*",
    },
  },
  webpack(config, { isServer }) {
    config.resolve.alias["@public"] = join(import.meta.dirname, "public");
    if (!isServer) config.resolve.alias["yjs$"] = yjsBrowserEntry;
    return config;
  },
  allowedDevOrigins: ["127.0.0.1", "[::1]"],
  async redirects() {
    return [...adminRedirects];
  },
  async rewrites() {
    // Route WebSocket upgrades and Canvas traffic first, then forward all remaining
    // /api/* requests directly to the Go backend gateway (no Next.js BFF hop).
    const backend = getBackendOrigin();
    return {
      beforeFiles: [
        {
          source: "/api/billing/wallet/live",
          destination: `${backend}/api/billing/wallet/live`,
        },
        {
          source: "/api/canvases/:id/live",
          destination: `${getCanvasLiveOrigin()}/api/canvases/:id/live`,
        },
        ...(process.env.GLOWLOOM_CANVAS_LIVE_ORIGIN
          ? [
              "/api/canvas-locations/:id",
              "/api/projects/:pid/canvases",
              "/api/canvases/:id",
              "/api/canvases/:id/director-recovery/:nid",
            ].map((source) => ({
              source,
              destination: `${getCanvasLiveOrigin()}${source}`,
            }))
          : []),
      ],
      afterFiles: [
        { source: "/api/:path*", destination: `${backend}/api/:path*` },
        { source: "/favicon.ico", destination: "/brand/logo.svg" },
      ],
      fallback: [],
    };
  },
};

export default nextConfig;
