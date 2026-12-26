import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { adminRedirects } from "./src/components/layout/routes";
import type { NextConfig } from "next";
import { getBackendOrigin } from "./src/server/backend-origin";

const yjsBrowserEntry = join(
  dirname(createRequire(import.meta.url).resolve("yjs/package.json")),
  "dist/yjs.mjs",
);

const nextConfig: NextConfig = {
  output: "standalone",
  // RSC and SSR must share the same Yjs constructors in the Node process.
  serverExternalPackages: ["yjs"],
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
    // Route WebSocket upgrades and all /api/* traffic exclusively to the unified Go backend gateway
    // (BeefTV pattern: single Go backend handles API, AI Gateway, Wallet WS, and Canvas reverse proxy).
    const backend = getBackendOrigin();
    return {
      beforeFiles: [
        {
          source: "/api/billing/wallet/live",
          destination: `${backend}/api/billing/wallet/live`,
        },
        {
          source: "/api/canvases/:id/live",
          destination: `${backend}/api/canvases/:id/live`,
        },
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
