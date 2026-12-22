import { z } from "zod";

const id = z.string().min(1).max(128);
const position = z.number().int().nonnegative();
const version = z.literal(1);
const revision = { version, revision: position, commit_seq: position };
const envelope = z.object({
  change: z.discriminatedUnion("kind", [
    z.strictObject({ ...revision, kind: z.literal("create") }),
    z.strictObject({
      ...revision,
      kind: z.literal("update"),
      base_revision: position,
      targets: z
        .array(
          z.strictObject({
            node_id: id,
            fields: z
              .array(z.enum(["title", "text"]))
              .min(1)
              .max(2),
          }),
        )
        .min(1)
        .max(64),
    }),
  ]),
  surface: z.strictObject({
    version,
    type: z.literal("canvas.nodes"),
    items: z
      .array(
        z.strictObject({
          node_id: id,
          actions: z
            .array(z.enum(["focus", "continue"]))
            .min(1)
            .max(2),
        }),
      )
      .min(1)
      .max(64),
  }),
});

export function readSceneSurface(data: Record<string, unknown>) {
  const result = envelope.safeParse(data);
  if (!result.success) return;
  const { change, surface } = result.data;
  if (data.revision !== undefined && data.revision !== change.revision) return;
  if (
    change.kind === "update" &&
    (change.base_revision + 1 !== change.revision || data.created_count !== 0)
  )
    return;
  const ids =
    change.kind === "create"
      ? data.created_node_ids
      : change.targets.map((t) => t.node_id);
  if (
    !Array.isArray(ids) ||
    ids.length !== surface.items.length ||
    new Set(ids).size !== ids.length ||
    (change.kind === "create" && data.created_count !== ids.length) ||
    surface.items.some(
      (item, i) =>
        item.node_id !== ids[i] ||
        new Set(item.actions).size !== item.actions.length,
    )
  )
    return;
  return result.data;
}
