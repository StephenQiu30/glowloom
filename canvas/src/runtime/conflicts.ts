import * as Y from "yjs";
import { canonicalJson } from "../document/canonical.js";

type PositionID = { client: number; clock: number };
type GroupTarget = (key: string) => string | undefined;

const nodeGroup = (id: string, field: string) => `node/${id}/${field}`;
const edgeGroup = (id: string) => `edge/${id}`;
const dataGroup = (id: string, key: string) => {
  if (key === "title" || key === "native" || key === "zIndex")
    return nodeGroup(id, key === "zIndex" ? "geometry" : key);
  if (key.startsWith("reference:")) return nodeGroup(id, key);
};
const identity = (value: PositionID) => `${value.client}:${value.clock}`;

/** Collect actual map targets, including assignments that lose in the merged Yjs graph. */
export function observeConflictGroups(
  doc: Y.Doc,
  oldState: Uint8Array,
  incoming: Uint8Array,
  stale: boolean,
) {
  const root = doc.getMap("canvas");
  const nodes = root.get("nodes") as Y.Map<any>;
  const connections = root.get("connections") as Y.Map<any>;
  const target = new Map<Y.AbstractType<any>, GroupTarget>();
  const targetByID = new Map<string, GroupTarget>();
  const writes = new Set<string>();
  const reads = new Set<string>();
  const register = (
    map: Y.AbstractType<any> | undefined,
    resolve: GroupTarget,
  ) => {
    if (!map) return;
    target.set(map, resolve);
    const position = Y.createRelativePositionFromTypeIndex(map, 0).type;
    if (position) targetByID.set(identity(position), resolve);
  };
  register(root, (key) => (key === "title" ? "canvas/title" : undefined));
  register(nodes, (id) => nodeGroup(id, "life"));
  register(connections, edgeGroup);
  for (const [id, node] of nodes) {
    register(node, (key) =>
      key === "placement" || key === "size"
        ? nodeGroup(id, "geometry")
        : key === "parameters"
          ? nodeGroup(id, "parameters")
          : undefined,
    );
    register(node.get("data"), (key) => dataGroup(id, key));
    const parameters = node.get("parameters");
    register(parameters, (key) =>
      key === "config" ? nodeGroup(id, "parameters") : undefined,
    );
    register(parameters?.get("values"), (key) =>
      nodeGroup(id, `parameter:${key}`),
    );
  }
  for (const [id, edge] of connections)
    register(edge, (key) => (key === "data" ? edgeGroup(id) : undefined));

  // A cumulative diff may repeat tombstones. Old map entries still carry their
  // structural address even when their content has already been collected.
  if (stale) {
    const deleted = Y.decodeUpdate(incoming).ds.clients;
    if (deleted.size) {
      const { structs } = Y.decodeUpdate(oldState);
      const mapItems = new Map<string, Y.Item>();
      for (const item of structs)
        if (item instanceof Y.Item && item.length === 1)
          mapItems.set(identity(item.id), item);

      const cache = new Map<Y.Item, string | undefined>();
      const findGroup = (start: Y.Item) => {
        const seen: Y.Item[] = [];
        let item: Y.Item | undefined = start;
        let group: string | undefined;
        while (item) {
          if (cache.has(item)) {
            group = cache.get(item);
            break;
          }
          seen.push(item);
          if (typeof item.parentSub === "string") {
            const parent: unknown = item.parent;
            if (parent === "canvas") group = target.get(root)?.(item.parentSub);
            else if (parent && typeof parent === "object" && "client" in parent)
              group = targetByID.get(identity(parent as PositionID))?.(
                item.parentSub,
              );
            break;
          }
          const origin: PositionID | null = item.origin ?? item.rightOrigin;
          item = origin ? mapItems.get(identity(origin)) : undefined;
        }
        for (const visited of seen) cache.set(visited, group);
        return group;
      };

      // Process the sorted ranges by client without scanning every clock.
      const indices = new Map<number, number>();
      for (const item of structs) {
        const ranges = deleted.get(item.id.client);
        if (!ranges) continue;
        let index = indices.get(item.id.client) ?? 0;
        while (
          index < ranges.length &&
          ranges[index].clock + ranges[index].len <= item.id.clock
        )
          index++;
        indices.set(item.id.client, index);
        if (
          index >= ranges.length ||
          item.id.clock + item.length <= ranges[index].clock
        )
          continue;
        if (item instanceof Y.GC)
          throw Object.assign(new Error("TARGET_DELETED"), {
            code: "TARGET_DELETED",
            definitive: true,
          });
        if (!(item instanceof Y.Item) || item.id.clock < ranges[index].clock)
          continue;
        const group = findGroup(item);
        if (group) reads.add(group);
      }
    }
  }

  doc.once("afterTransaction", (transaction: Y.Transaction) => {
    for (const [type, keys] of transaction.changed) {
      const resolve = target.get(type);
      if (!resolve) continue;
      for (const key of keys) {
        const group = typeof key === "string" && resolve(key);
        if (group) writes.add(group);
      }
    }
  });

  return { reads, writes };
}

const mediaBinding = (native: any) => [
  native?.media_ref ?? null,
  native?.ref_id ?? null,
  native?.ref_type ?? null,
  native?.config?.editor?.fileReferences ?? null,
  native?.config?.editor?.metadata?.naturalWidth ?? null,
  native?.config?.editor?.metadata?.naturalHeight ?? null,
  native?.config?.editor?.metadata?.freeResize ?? null,
];
const nodesByID = (snapshot: any) =>
  new Map<string, any>(
    snapshot.graph.nodes.map((node: any) => [node.id, node]),
  );
const edgesByID = (snapshot: any) =>
  new Map<string, any>(
    snapshot.graph.connections.map((edge: any) => [edge.id, edge]),
  );

export function conflictGroups(
  { reads, writes }: ReturnType<typeof observeConflictGroups>,
  previous: any,
  next: any,
) {
  const before = nodesByID(previous),
    after = nodesByID(next);
  for (const key of new Set([...reads, ...writes])) {
    const [kind, id, field] = key.split("/");
    if (kind !== "node") continue;
    // Cascading Yjs tombstones of an explicitly deleted live node carry old
    // field addresses. Its removal depends on the lifetime, not those values.
    const life = nodeGroup(id, "life");
    if (
      field !== "life" &&
      writes.has(life) &&
      before.has(id) &&
      !after.has(id)
    ) {
      reads.delete(key);
      writes.delete(key);
      continue;
    }
    reads.add(life);
    if (
      field === "native" &&
      canonicalJson(mediaBinding(before.get(id)?.native)) !==
        canonicalJson(mediaBinding(after.get(id)?.native))
    ) {
      reads.add(nodeGroup(id, "geometry"));
      writes.add(nodeGroup(id, "media"));
    }
    if (field.startsWith("parameter:")) reads.add(nodeGroup(id, "parameters"));
    if (field === "geometry") {
      reads.add(nodeGroup(id, "media"));
      for (const index of [before, after]) {
        const visited = new Set([id]);
        let parent = index.get(id)?.parentId;
        while (typeof parent === "string" && !visited.has(parent)) {
          visited.add(parent);
          reads.add(nodeGroup(parent, "life"));
          reads.add(nodeGroup(parent, "geometry"));
          parent = index.get(parent)?.parentId;
        }
      }
    }
  }
  const oldEdges = edgesByID(previous),
    newEdges = edgesByID(next);
  for (const key of writes) {
    if (!key.startsWith("edge/")) continue;
    const id = key.slice("edge/".length);
    for (const edge of [oldEdges.get(id), newEdges.get(id)]) {
      if (!edge) continue;
      reads.add(nodeGroup(edge.fromNodeId, "life"));
      reads.add(nodeGroup(edge.toNodeId, "life"));
    }
  }

  return { writes: [...writes].sort(), reads: [...reads].sort() };
}
