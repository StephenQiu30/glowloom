/** @jest-environment node */

import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { it } from "@jest/globals";

it("所有浏览器夹具都能解析同一宿主组件和编辑器公共元数据", async () => {
  // Rolldown's native plugin bindings need the same Node realm as Vite.
  const probe = fileURLToPath(
    new URL("../browser/check-canvas-host.mjs", import.meta.url),
  );
  await promisify(execFile)(process.execPath, [probe], { timeout: 30_000 });
}, 35_000);
