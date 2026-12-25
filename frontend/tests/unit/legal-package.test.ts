import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";

import { expect, it } from "@jest/globals";

it("public downloads match the immutable registration package", async () => {
  // The registration gate was retired in 4b2514385. Pin the original server manifest.
  const version = "2026-10-15.1";
  const manifest = await readFile(
    `public/legal/${version}/manifest.json`,
    "utf8",
  );
  expect(createHash("sha256").update(manifest).digest("hex")).toBe(
    "a1308a41d6280e31677932bb4c3497718b4e0490fb2396be2d5aa801110f2ff6",
  );
  const server = JSON.parse(manifest);
  expect(server.version).toBe(version);
  expect(server.status).toBe("prepared-not-effective");
  for (const doc of server.documents) {
    const download = await readFile(
      `public/legal/${server.version}/${doc.path.slice(1)}.md`,
      "utf8",
    );
    expect(download).toBe(doc.text);
    expect(createHash("sha256").update(download).digest("hex")).toBe(
      doc.sha256,
    );
  }
});
