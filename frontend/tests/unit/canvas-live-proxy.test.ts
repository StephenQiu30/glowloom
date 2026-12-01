import config from "../../next.config";

import { afterEach, expect, it } from "@jest/globals";

import { restoreEnv, stubEnv } from "../test-mocks";

afterEach(() => restoreEnv());
it("routes Upgrade before the fetch catch-all to the build-owned backend", async () => {
  stubEnv("GLOWLOOM_BACKEND_ORIGIN", "http://backend:18080");
  const rewrites = await config.rewrites!();
  expect(rewrites).toMatchObject({
    beforeFiles: [
      {
        source: "/api/billing/wallet/live",
        destination: "http://backend:18080/api/billing/wallet/live",
      },
      {
        source: "/api/canvases/:id/live",
        destination: "http://backend:18080/api/canvases/:id/live",
      },
    ],
  });
});
