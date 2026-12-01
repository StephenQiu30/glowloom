import { GET } from "@/app/healthz/route";

import { describe, expect, it } from "@jest/globals";

describe("GET /healthz", () => {
  it("reports ok", async () => {
    const response = GET();

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: "ok" });
  });
});
