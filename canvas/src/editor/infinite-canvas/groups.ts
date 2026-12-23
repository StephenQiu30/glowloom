// Adapted from basketikun/infinite-canvas @ 1eff1c6, packages/shared/src/canvas/ops/groups.ts
// Copyright (c) 2026 basketikun. MIT, see infinite-canvas.txt.
import {
  CanvasNodeType,
  type CanvasNodeData,
  type CanvasConnection,
} from './schema.js';

export function nodeBounds(
  nodes: readonly Pick<CanvasNodeData, 'position' | 'width' | 'height'>[],
) {
  let left = Infinity;
  let top = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;
  for (const node of nodes) {
    if (node.position.x < left) left = node.position.x;
    if (node.position.y < top) top = node.position.y;
    const nodeRight = node.position.x + node.width;
    const nodeBottom = node.position.y + node.height;
    if (nodeRight > right) right = nodeRight;
    if (nodeBottom > bottom) bottom = nodeBottom;
  }
  return {left, top, right, bottom};
}

export const GROUP_WRAP_PADDING = 24;
export const GROUP_WRAP_TOP_PADDING = 52;

function selectedGroupIds(
  selectedIds: Set<string>,
  nodes: readonly CanvasNodeData[],
) {
  return new Set(
    nodes
      .filter(
        node => selectedIds.has(node.id) && node.type === CanvasNodeType.Group,
      )
      .map(node => node.id),
  );
}

export function collectGroupMemberNodes(
  selectedIds: Set<string>,
  nodes: readonly CanvasNodeData[],
) {
  const groups = selectedGroupIds(selectedIds, nodes);
  return nodes.filter(
    node =>
      node.type !== CanvasNodeType.Group &&
      (selectedIds.has(node.id) ||
        (node.metadata?.groupId !== undefined &&
          groups.has(node.metadata.groupId))),
  );
}

export function getGroupWrapRect(members: Parameters<typeof nodeBounds>[0]) {
  const bounds = nodeBounds(members);
  return {
    x: bounds.left - GROUP_WRAP_PADDING,
    y: bounds.top - GROUP_WRAP_TOP_PADDING,
    width: bounds.right - bounds.left + GROUP_WRAP_PADDING * 2,
    height:
      bounds.bottom - bounds.top + GROUP_WRAP_TOP_PADDING + GROUP_WRAP_PADDING,
  };
}

export function canGroupSelectedNodes(
  selectedIds: Set<string>,
  nodes: readonly CanvasNodeData[],
) {
  const members = collectGroupMemberNodes(selectedIds, nodes);
  if (members.length < 2) return false;
  const groupId = members[0]!.metadata?.groupId;
  return !groupId || members.some(node => node.metadata?.groupId !== groupId);
}

export function canUngroupSelectedNodes(
  selectedIds: Set<string>,
  nodes: readonly CanvasNodeData[],
) {
  return nodes.some(
    node =>
      selectedIds.has(node.id) &&
      (node.type === CanvasNodeType.Group || Boolean(node.metadata?.groupId)),
  );
}

function emptyGroupIds(nodes: CanvasNodeData[], candidates: Set<string>) {
  const used = new Set(
    nodes.flatMap(node =>
      node.type !== CanvasNodeType.Group && node.metadata?.groupId
        ? [node.metadata.groupId]
        : [],
    ),
  );
  return new Set(
    nodes
      .filter(
        node =>
          node.type === CanvasNodeType.Group &&
          candidates.has(node.id) &&
          !used.has(node.id),
      )
      .map(node => node.id),
  );
}

function withoutRemoved(
  nodes: CanvasNodeData[],
  connections: CanvasConnection[],
  removedIds: Set<string>,
) {
  return {
    nodes: nodes.filter(node => !removedIds.has(node.id)),
    connections: connections.filter(
      connection =>
        !removedIds.has(connection.fromNodeId) &&
        !removedIds.has(connection.toNodeId),
    ),
  };
}

export function applyGroupSelection(
  selectedIds: Set<string>,
  nodes: CanvasNodeData[],
  connections: CanvasConnection[],
  group: CanvasNodeData,
) {
  const members = collectGroupMemberNodes(selectedIds, nodes);
  if (members.length < 2) return null;
  const memberIds = new Set(members.map(node => node.id));
  const previousGroupIds = new Set(
    members.flatMap(node =>
      node.metadata?.groupId ? [node.metadata.groupId] : [],
    ),
  );
  const flattenedGroupIds = selectedGroupIds(selectedIds, nodes);
  const updated = nodes
    .filter(node => !flattenedGroupIds.has(node.id))
    .map(node =>
      memberIds.has(node.id)
        ? {...node, metadata: {...node.metadata, groupId: group.id}}
        : node,
    );
  const insertAt = updated.findIndex(node => memberIds.has(node.id));
  const withGroup =
    insertAt < 0
      ? [...updated, group]
      : [...updated.slice(0, insertAt), group, ...updated.slice(insertAt)];
  const next = withoutRemoved(
    withGroup,
    connections,
    new Set([
      ...flattenedGroupIds,
      ...emptyGroupIds(withGroup, previousGroupIds),
    ]),
  );
  return {...next, selectedIds: [group.id]};
}

export function applyUngroupSelection(
  selectedIds: Set<string>,
  nodes: CanvasNodeData[],
  connections: CanvasConnection[],
) {
  const flattenedGroupIds = selectedGroupIds(selectedIds, nodes);
  if (
    !flattenedGroupIds.size &&
    !nodes.some(node => selectedIds.has(node.id) && node.metadata?.groupId)
  )
    return null;
  const releasedIds = new Set<string>();
  const previousGroupIds = new Set<string>();
  const updated = nodes
    .filter(node => !flattenedGroupIds.has(node.id))
    .map(node => {
      const groupId = node.metadata?.groupId;
      if (!groupId) return node;
      if (!flattenedGroupIds.has(groupId) && !selectedIds.has(node.id))
        return node;
      releasedIds.add(node.id);
      previousGroupIds.add(groupId);
      return {...node, metadata: {...node.metadata, groupId: undefined}};
    });
  const next = withoutRemoved(
    updated,
    connections,
    new Set([
      ...flattenedGroupIds,
      ...emptyGroupIds(updated, previousGroupIds),
    ]),
  );
  return {
    ...next,
    selectedIds: next.nodes
      .filter(node => selectedIds.has(node.id) || releasedIds.has(node.id))
      .map(node => node.id),
  };
}

export function setGroupMembers(
  groupId: string,
  memberIds: Set<string>,
  nodes: CanvasNodeData[],
  connections: CanvasConnection[],
) {
  const group = nodes.find(node => node.id === groupId);
  if (group?.type !== CanvasNodeType.Group) throw new Error('GROUP_NOT_FOUND');
  const members = nodes.filter(node => memberIds.has(node.id));
  if (
    members.length !== memberIds.size ||
    members.some(node => node.type === CanvasNodeType.Group)
  )
    throw new Error('GROUP_MEMBER_INVALID');
  const previousGroupIds = new Set(
    members.flatMap(node =>
      node.metadata?.groupId && node.metadata.groupId !== groupId
        ? [node.metadata.groupId]
        : [],
    ),
  );
  const rect = members.length ? getGroupWrapRect(members) : null;
  const updated = nodes.map(node => {
    if (node.id === groupId && rect)
      return {
        ...node,
        position: {x: rect.x, y: rect.y},
        width: rect.width,
        height: rect.height,
      };
    if (memberIds.has(node.id))
      return {...node, metadata: {...node.metadata, groupId}};
    if (node.metadata?.groupId === groupId)
      return {...node, metadata: {...node.metadata, groupId: undefined}};
    return node;
  });
  return withoutRemoved(
    updated,
    connections,
    emptyGroupIds(updated, previousGroupIds),
  );
}

type CanvasTreeNode = Pick<CanvasNodeData, 'id'> & {
  metadata?: {groupId?: string | undefined} | undefined;
};

const childrenBySnapshot = new WeakMap<
  readonly CanvasTreeNode[],
  Map<string, string[]>
>();

export function canvasSubtreeIDs(
  nodes: readonly CanvasTreeNode[],
  roots: Iterable<string>,
) {
  let children = childrenBySnapshot.get(nodes);
  if (!children) {
    children = new Map();
    for (const node of nodes) {
      const parent = node.metadata?.groupId;
      if (!parent) continue;
      const list = children.get(parent);
      if (list) list.push(node.id);
      else children.set(parent, [node.id]);
    }
    childrenBySnapshot.set(nodes, children);
  }
  // Set iteration includes appended children and visits each ID only once.
  const ids = new Set(roots);
  for (const id of ids)
    for (const child of children.get(id) ?? []) ids.add(child);
  return ids;
}
