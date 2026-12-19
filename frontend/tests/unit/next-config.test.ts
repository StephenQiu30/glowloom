/** @jest-environment node */

import { afterEach, describe, expect, it } from "@jest/globals";

describe("Next.js unified Go backend gateway rewrites (no BFF, no nginx)", () => {
  const prevBackend = process.env.GLOWLOOM_BACKEND_ORIGIN;

  afterEach(() => {
    if (prevBackend === undefined) delete process.env.GLOWLOOM_BACKEND_ORIGIN;
    else process.env.GLOWLOOM_BACKEND_ORIGIN = prevBackend;
  });

  it("forwards WebSocket upgrades and all /api/:path* exclusively to the Go backend gateway", async () => {
    process.env.GLOWLOOM_BACKEND_ORIGIN = "http://backend:8080";

    const mod = await import("../../next.config");
    const nextConfig = mod.default;
    const rewrites = await nextConfig.rewrites?.();
    expect(rewrites).toBeTruthy();
    if (!rewrites || Array.isArray(rewrites)) {
      throw new Error("expected structured rewrites");
    }

    expect(rewrites.beforeFiles).toEqual([
      {
        source: "/api/billing/wallet/live",
        destination: "http://backend:8080/api/billing/wallet/live",
      },
      {
        source: "/api/canvases/:id/live",
        destination: "http://backend:8080/api/canvases/:id/live",
      },
    ]);
    expect(rewrites.afterFiles).toEqual(
      expect.arrayContaining([
        {
          source: "/api/:path*",
          destination: "http://backend:8080/api/:path*",
        },
      ]),
    );
  });
});
