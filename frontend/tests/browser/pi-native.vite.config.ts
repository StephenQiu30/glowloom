import { defineConfig, type Plugin } from "vite";
import base from "./canvas.vite.config";
import { canvasFixtureCache } from "./canvas-host";

const target = new URL(process.env.PI_BROWSER_ORIGIN!);
if (target.hostname !== "127.0.0.1" || target.protocol !== "http:")
  throw new Error("Loopback only");
const browserURL = new URL(process.env.PI_BROWSER_URL!);
if (
  browserURL.hostname !== "127.0.0.1" ||
  browserURL.protocol !== "http:" ||
  !browserURL.port
)
  throw new Error("Only an isolated browser origin is supported");
const pages: Plugin = {
  name: "pi-native-pages",
  configureServer(server) {
    server.middlewares.use((req, _, next) => {
      if (req.url && /^\/(canvas)?(?:\?|$)/.test(req.url))
        req.url = "/tests/browser/pi-native.html";
      next();
    });
  },
};
export default defineConfig({
  ...base,
  cacheDir: canvasFixtureCache("pi-native"),
  define: {
    ...base.define,
    __PI_BROWSER__: JSON.stringify({
      actorID: process.env.PI_BROWSER_ACTOR,
      projectID: process.env.PI_BROWSER_PROJECT,
      scopeID: process.env.PI_BROWSER_SCOPE,
    }),
  },
  plugins: [...base.plugins, pages],
  server: {
    host: "127.0.0.1",
    port: Number(browserURL.port),
    strictPort: true,
    watch: null,
    proxy: { "/api": { target: target.origin, ws: true } },
  },
});
