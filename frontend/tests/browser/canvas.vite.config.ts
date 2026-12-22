import {
  canvasFixtureCache,
  canvasHostAliases,
  canvasHostPublicJson,
  canvasFixtureOptimizeDeps,
} from "./canvas-host";
import path from "node:path";
import { createRequire } from "node:module";
import react from "@vitejs/plugin-react";

const require = createRequire(import.meta.url);
const proseMirrorAliases = Object.fromEntries(
  ["model", "state", "transform", "view"].map((module) => {
    const name = `prosemirror-${module}`;
    const requirePM = createRequire(require.resolve(`@tiptap/pm/${module}`));
    return [name, path.join(path.dirname(requirePM.resolve(name)), "index.js")];
  }),
);

const qaPort = process.env.GLOWLOOM_CANVAS_QA_PORT;
if (
  qaPort &&
  (!/^\d+$/.test(qaPort) || Number(qaPort) < 1 || Number(qaPort) > 65535)
)
  throw new Error("Invalid Canvas QA port");
const config = {
  cacheDir: canvasFixtureCache("canvas"),
  root: path.resolve(import.meta.dirname, "../.."),
  optimizeDeps: canvasFixtureOptimizeDeps,
  plugins: [canvasHostPublicJson(), react()],
  define: { "process.env": "{}" },
  resolve: {
    dedupe: ["react", "react-dom", "yjs"],
    alias: {
      ...canvasHostAliases,
      ...proseMirrorAliases,
      "@": path.resolve(import.meta.dirname, "../../src"),
      "next/navigation": path.resolve(
        import.meta.dirname,
        "canvas-navigation.ts",
      ),
    },
  },
  server: {
    ...(qaPort
      ? {
          proxy: { "/api": { target: "http://127.0.0.1:" + qaPort, ws: true } },
        }
      : {}),
    host: "127.0.0.1",
    port: 5198,
    strictPort: true,
  },
};

export default config;
