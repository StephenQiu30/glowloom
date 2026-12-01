import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createServer } from "vite";
import { canvasHostAliases } from "./canvas-host.ts";

const fixtures = import.meta.dirname;

for (const config of readdirSync(fixtures).filter((name) =>
  name.endsWith(".vite.config.ts"),
)) {
  const temporary = mkdtempSync(
    path.join(tmpdir(), "glowloom-editor-fixture-"),
  );
  const server = await createServer({
    configFile: path.join(fixtures, config),
    cacheDir: temporary,
    server: { middlewareMode: true, watch: null },
    optimizeDeps: { noDiscovery: true, include: [] },
    logLevel: "silent",
  });
  try {
    const plugins = server.environments.client.pluginContainer;
    const toolbar = await plugins.resolveId("@/components/ui/toolbar");
    assert.equal(
      toolbar?.id,
      path.join(canvasHostAliases["@"], "components/ui/toolbar.tsx"),
    );
    const metadata = await plugins.resolveId(
      "@public/director/catalog/manifest.json",
    );
    assert.match(metadata?.id ?? "", /^\0canvas-host-public-json:/);
    const loaded = await plugins.load(metadata.id);
    assert.ok(
      (typeof loaded === "string" ? loaded : loaded?.code)?.includes(
        "export default",
      ),
    );
  } finally {
    await server.close();
    rmSync(temporary, { recursive: true, force: true });
  }
}
