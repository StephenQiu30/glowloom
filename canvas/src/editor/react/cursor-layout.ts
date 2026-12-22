// Shared with the Glowloom workspace. Keep presence in viewport pixels.
import type {CSSProperties} from 'react';
import type {LayoutNode} from '../projection.js';
import {activityPriority, type CanvasPeer} from '../presence.js';
type Bounds = {left: number; top: number; right: number; bottom: number};
export type PeerCursor<T extends CanvasPeer = CanvasPeer> = {
  peer: T;
  point: {x: number; y: number};
  anchor?: {target: LayoutNode; source: LayoutNode};
  showLabel?: boolean;
};

const labelWidth = 240;
const labelHeight = 22;
const tagGap = 4;
const pointerWidth = 16;
const labelRow = 24;
const clamp = (value: number, min: number, max: number) =>
  Math.max(min, Math.min(value, max));

type ChromeInsets = {top: number; bottom: number};

export const cursorMetrics = {
  labelWidth,
  labelHeight,
  tagGap,
  pointerWidth,
} as const;
export function visibleNode(node: LayoutNode, bounds: Bounds) {
  const {x, y} = node.position;
  return (
    x < bounds.right &&
    y < bounds.bottom &&
    x + node.width > bounds.left &&
    y + node.height > bounds.top
  );
}

// Work in screen pixels so a zoomed card never scales the badge or its gutter.
function activityLabel(
  {target, source}: NonNullable<PeerCursor['anchor']>,
  bounds: Bounds,
  zoom: number,
  width: number,
  maxWidth: number,
  maxTop: number,
) {
  const start = (target.position.x - bounds.left) * zoom;
  const end = start + target.width * zoom;
  const top = (target.position.y - bounds.top) * zoom;
  const bottom = top + target.height * zoom;
  const gap = tagGap * 2;
  const fitsLeft = start - gap - maxWidth >= tagGap;
  const fitsRight = end + gap + maxWidth <= width - tagGap;
  // A drag preview should leave the original card readable too.
  const towardsLeft = target.position.x < source.position.x;
  if (fitsLeft && (!fitsRight || towardsLeft))
    return {left: start - gap - maxWidth, top: top + tagGap, onLeft: true};
  if (fitsRight) return {left: end + gap, top: top + tagGap, onLeft: false};
  return {
    left: start,
    top: bottom + gap <= maxTop ? bottom + gap : top + gap,
    onLeft: false,
  };
}

// Reserve the heading and the placeholder in the card. These are screen-space
// bounds, independent of network timing, cursor movement and DOM measurement.
function taskRegions(
  tasks: readonly LayoutNode[],
  bounds: Bounds,
  zoom: number,
) {
  const regions: Bounds[] = [];
  for (const node of tasks) {
    if (!visibleNode(node, bounds)) continue;
    const left = (node.position.x - bounds.left) * zoom;
    const right = left + node.width * zoom;
    const y = (node.position.y - bounds.top) * zoom;
    const center = y + (node.height * zoom) / 2;
    const half = (labelRow * zoom) / 2;
    regions.push(
      {left, right, top: y - 32, bottom: y},
      {left, right, top: center - half, bottom: center + half},
    );
  }
  return regions;
}

export function layoutCursorLabels<T extends CanvasPeer>(
  cursors: PeerCursor<T>[],
  bounds: Bounds,
  zoom: number,
  chrome: ChromeInsets,
  tasks: readonly LayoutNode[],
) {
  const width = (bounds.right - bounds.left) * zoom;
  const height = (bounds.bottom - bounds.top) * zoom;
  const maxWidth = Math.min(labelWidth, Math.max(1, width - tagGap * 2));
  const minTop = chrome.top + tagGap;
  const maxTop = height - chrome.bottom - labelHeight - tagGap;
  if (maxTop < minTop || width < labelHeight + tagGap * 2) {
    return cursors.map(({peer, point, anchor}) => ({
      peer,
      point,
      anchored: !!anchor,
      labelPosition: undefined,
    }));
  }
  const rowAttempts = Math.ceil((maxTop - minTop) / labelRow) * 2;
  const placed = taskRegions(tasks, bounds, zoom);
  // Fixed reading-size boxes keep layout predictable when participant names
  // arrive asynchronously. Let active editors choose the nearest rows first.
  return cursors
    .slice()
    .sort(
      (a, b) =>
        activityPriority(b.peer) - activityPriority(a.peer) ||
        a.peer.clientId.localeCompare(b.peer.clientId),
    )
    .map(({peer, point, anchor, showLabel}) => {
      const anchored = !!anchor;
      if (showLabel === false) return {peer, point, anchored};
      const x = (point.x - bounds.left) * zoom;
      const y = (point.y - bounds.top) * zoom;
      const activity =
        anchor && activityLabel(anchor, bounds, zoom, width, maxWidth, maxTop);
      const onLeft =
        activity?.onLeft ??
        (x + pointerWidth + tagGap + maxWidth > width - tagGap &&
          x >= width / 2);
      const left = clamp(
        activity?.left ??
          (onLeft ? x - tagGap - maxWidth : x + pointerWidth + tagGap),
        tagGap,
        width - maxWidth - tagGap,
      );
      const preferred = clamp(activity?.top ?? y, minTop, maxTop);
      let top: number | undefined;
      for (let row = 0; row <= rowAttempts; row++) {
        const step = Math.ceil(row / 2) * labelRow * (row % 2 ? 1 : -1);
        const candidate = preferred + step;
        if (candidate < minTop || candidate > maxTop) continue;
        if (
          !placed.some(
            box =>
              left + maxWidth + tagGap > box.left &&
              left < box.right + tagGap &&
              candidate + labelRow > box.top &&
              candidate < box.bottom,
          )
        ) {
          top = candidate;
          break;
        }
      }
      if (top === undefined) return {peer, point, anchored};
      placed.push({
        left,
        right: left + maxWidth,
        top,
        bottom: top + labelRow,
      });
      const labelPosition: CSSProperties = {
        position: 'absolute',
        left: left - x + (onLeft ? maxWidth : 0),
        top: top - y,
        maxWidth,
        transform: onLeft ? 'translateX(-100%)' : undefined,
      };
      return {peer, point, labelPosition, anchored};
    });
}
