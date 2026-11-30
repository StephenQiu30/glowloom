import { isProjectID } from "@/components/projects/project";

export function revision(value: unknown): string {
  if (
    typeof value !== "string" ||
    !/^(0|[1-9]\d*)$/.test(value) ||
    BigInt(value) > BigInt("9223372036854775807")
  )
    throw new Error("画布版本无效");
  return value;
}

/** A full read-only snapshot never becomes the editable graph or a save payload. */
export function validateHistoricalSnapshot(dto: API.DocumentDTO) {
  const ids = new Set<string>();
  for (const node of dto.nodes ?? []) {
    if (
      !isProjectID(node.id) ||
      ids.has(node.id) ||
      ![node.x, node.y, node.width, node.height].every(
        (v) => typeof v === "number" && Number.isFinite(v),
      ) ||
      node.width! <= 0 ||
      node.height! <= 0
    )
      throw new Error("画布节点身份或尺寸无效");
    ids.add(node.id);
  }
  const edgeIDs = new Set<string>();
  for (const edge of dto.edges ?? []) {
    if (
      !isProjectID(edge.id) ||
      edgeIDs.has(edge.id) ||
      !ids.has(edge.source_node_id!) ||
      !ids.has(edge.target_node_id!)
    )
      throw new Error("画布关系无效");
    edgeIDs.add(edge.id);
  }
}

/** Minimal contiguous edit in UTF-16 units; never splits surrogate pairs. */
