import {
  revision,
  validateHistoricalSnapshot,
} from "@/components/canvas/service-document";
import { serviceGraph } from "@/components/canvas/service-graph";
import { emptyPromptDraft } from "@/components/generation/prompt-document";

import { expect, it } from "@jest/globals";

const dto: API.DocumentDTO = {
  id: "10000000-0000-4000-8000-000000000001",
  project_id: "10000000-0000-4000-8000-000000000002",
  revision: "9007199254740993",
  schema_version: 1,
  operation_version: 1,
  permissions: { read: true, write: true },
  nodes: [],
  edges: [],
};
it("preserves canonical 64-bit revisions", () => {
  expect(revision(dto.revision)).toBe(dto.revision);
  for (const bad of [1, "01", "-1", "9223372036854775808"])
    expect(() => revision(bad)).toThrow();
});
it("checks document/project identity and readable schema", () => {
  expect(serviceGraph(dto, dto.id!, dto.project_id!)).toMatchObject({
    nodes: [],
    connections: [],
  });
  expect(() => serviceGraph(dto, "wrong", dto.project_id!)).toThrow();
  expect(() => serviceGraph(dto, dto.id!, "wrong")).toThrow();
  for (const unsupported of [
    { ...dto, schema_version: 99 },
    { ...dto, permissions: { read: false, write: false } },
  ]) {
    expect(() => serviceGraph(unsupported, dto.id!, dto.project_id!)).toThrow();
  }
});
it("opens stored text with its validated composer through the active document projection", () => {
  const composer = emptyPromptDraft();
  composer.document.content = [
    { type: "paragraph", content: [{ type: "text", text: "已保存正文" }] },
  ];
  const stored: API.DocumentDTO = {
    ...dto,
    nodes: [
      {
        id: "10000000-0000-4000-8000-000000000003",
        node_type: "text",
        node_action: "resource",
        x: 1,
        y: 2,
        width: 240,
        height: 160,
        config: {
          format: "tiptap",
          format_version: 1,
          // The stored prompt contract uses explicit nulls for unset generation settings.
          composer: composer as unknown as NonNullable<
            API.CanvasDraft["composer"]
          >,
        },
      },
    ],
  };
  expect(serviceGraph(stored, dto.id!, dto.project_id!).nodes[0]).toMatchObject(
    {
      metadata: { content: "已保存正文" },
    },
  );
  const broken = structuredClone(stored);
  broken.nodes![0].config!.composer!.document = null!;
  expect(() => serviceGraph(broken, dto.id!, dto.project_id!)).toThrow();
});
it("accepts an empty historical graph without mutating the input", () => {
  const before = JSON.stringify(dto);
  validateHistoricalSnapshot(dto);
  expect(JSON.stringify(dto)).toBe(before);
});

it("rejects invalid node geometry and dangling relationships at the live and historical snapshot boundaries", () => {
  const node: API.NodeDTO = {
    id: "10000000-0000-4000-8000-000000000003",
    node_type: "text",
    node_action: "resource",
    x: 10,
    y: 20,
    width: 320,
    height: 180,
  };
  const cases = [
    {
      document: { ...dto, nodes: [{ ...node, width: -1 }] },
      error: "画布节点身份或尺寸无效",
    },
    {
      document: {
        ...dto,
        nodes: [node],
        edges: [
          {
            id: "10000000-0000-4000-8000-000000000004",
            source_node_id: node.id,
            target_node_id: "10000000-0000-4000-8000-000000000005",
          },
        ],
      },
      error: "画布关系无效",
    },
  ];
  for (const { document, error } of cases) {
    expect(() => validateHistoricalSnapshot(document)).toThrow(error);
    expect(() => serviceGraph(document, dto.id!, dto.project_id!)).toThrow(
      error,
    );
  }
});
