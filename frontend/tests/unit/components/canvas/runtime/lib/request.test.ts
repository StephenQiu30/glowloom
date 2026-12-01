/** @jest-environment node */

import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import {
  getGenerationOptions,
  listImageGenerationModels,
} from "@/components/canvas/runtime/api/generation-bff";
import { unwrap } from "@/components/canvas/runtime/lib/request";

import { afterAll, beforeAll, expect, it } from "@jest/globals";

const projectId = "deca74c9-403f-4fb2-afb3-ac3a58048bb8";
let server: Server;
let baseURL: string;
let received: URL;
beforeAll(async () => {
  server = createServer((request, response) => {
    received = new URL(request.url!, "http://localhost");
    response.setHeader("Content-Type", "application/json");
    if (
      received.pathname !== "/api/models" ||
      received.searchParams.get("project_id") !== projectId ||
      received.searchParams.get("capability") !== "image.generate" ||
      received.searchParams.has("modality")
    ) {
      response.writeHead(422).end(JSON.stringify({ code: "invalid_request" }));
      return;
    }
    response.end(
      JSON.stringify({
        ...(received.searchParams.has("cursor")
          ? {
              items: [
                {
                  id: "second",
                  display_name: "第二页图片",
                  available: true,
                  current_version: {
                    id: "release-two",
                    param_schema: [
                      {
                        field: "size",
                        type: "string",
                        label: "图片尺寸",
                        enum: ["2K"],
                      },
                    ],
                  },
                },
                {
                  id: "inactive",
                  available: false,
                  current_version: {
                    id: "disabled",
                    param_schema: [{ field: "hidden" }],
                  },
                },
              ],
            }
          : {
              next_cursor: "next-opaque",
              items: [
                {
                  id: "first",
                  available: true,
                  current_version: {
                    id: "release-one",
                    param_schema: [
                      {
                        key: "count",
                        type: "integer",
                        enum: [1, 2],
                        default: 1,
                      },
                    ],
                  },
                },
              ],
            }),
      }),
    );
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  baseURL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
});

it("translates canvas option queries without overwriting the Go model scope", async () => {
  const result = unwrap(
    await getGenerationOptions(
      { modality: "image" },
      { baseURL, params: { modality: "image", project_id: projectId } },
    ),
  );
  expect(received.searchParams.get("limit")).toBe("200");
  expect(received.searchParams.get("cursor")).toBe("next-opaque");
  expect(result.parameters).toEqual([
    {
      key: "count",
      label: "count",
      numeric: true,
      values: ["1", "2"],
      defaultValue: "1",
    },
    { key: "size", label: "图片尺寸", numeric: false, values: ["2K"] },
  ]);
});

it("offers available canvas models from later project pages", async () => {
  const models = unwrap(
    await listImageGenerationModels({
      baseURL,
      params: { project_id: projectId },
    }),
  );
  expect(models.map((item) => item.modelId)).toEqual([
    "release-one",
    "release-two",
  ]);
  expect(received.searchParams.get("cursor")).toBe("next-opaque");
});

it("reads only the selected release's parameter contract across project pages", async () => {
  const options = unwrap(
    await getGenerationOptions(
      { modality: "image", release_id: "release-two" },
      { baseURL, params: { project_id: projectId } },
    ),
  );
  expect(options.parameters?.map(({ key }) => key)).toEqual(["size"]);
});
