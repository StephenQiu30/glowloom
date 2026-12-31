"use client";
import { Typeset } from "@/components/ui/typeset";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { FeedbackToast } from "@/components/feedback/feedback-toast";
import { useState, useSyncExternalStore } from "react";
import dynamic from "next/dynamic";
import Image from "next/image";
import { ChevronDown, Pencil, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { CollapsibleTrigger } from "@/components/ui/collapsible";
import { Separator } from "@/components/ui/separator";
import { Toolbar } from "@/components/ui/toolbar";
import { canonical } from "@/components/generation/draft-save";
import type { CanvasYjsLiveSession } from "@/components/canvas/yjs-live-session";
import {
  cinemaKinds,
  cinemaLabels,
  cinemaSummary,
  cinemaSupports,
  kitKind,
  readCinemaKit,
  type CinemaKind,
  type CinemaKit,
} from "./cinema-kit-model.ts";
import { effectiveCinema, updateCinemaSetting } from "./cinema-kit-graph.ts";
import {
  CinemaPreview,
  CinemaToolMark,
  cinemaPreviewAsset,
} from "./cinema-preview.tsx";
import { LoadingState } from "@/components/layout/loading-state";
export const CinemaKitPicker = dynamic(
  () => import("./cinema-kit-picker.tsx").then((m) => m.CinemaKitPicker),
  {
    loading: () => (
      <LoadingState className="p-4">正在打开导演工具箱…</LoadingState>
    ),
  },
);
type Editing = {
  kind: CinemaKind;
  initial?: CinemaKit;
  baseline: string;
  epoch: ReturnType<CanvasYjsLiveSession["getDocumentEpoch"]>;
};
function identity(client: CanvasYjsLiveSession, nodeID: string) {
  const graph = client.getSnapshot().document,
    node = graph?.nodes.find((n) => n.id === nodeID);
  if (!graph || !node) throw new Error("设置节点已不存在");
  return canonical({
    config: node.serviceData?.config?.cinema_kit,
    edges: graph.connections.filter((e) => e.toNodeId === nodeID),
    sources: graph.nodes
      .filter(
        (n) =>
          graph.connections.some(
            (e) => e.toNodeId === nodeID && e.fromNodeId === n.id,
          ) && n.type === "cinema_studio",
      )
      .map((n) => ({ id: n.id, config: n.serviceData?.config?.cinema_kit })),
  });
}
async function save(
  client: CanvasYjsLiveSession,
  nodeID: string,
  editing: Editing,
  value?: CinemaKit,
) {
  const graph = client.getSnapshot().document;
  if (
    !graph ||
    client.getDocumentEpoch() !== editing.epoch ||
    identity(client, nodeID) !== editing.baseline
  )
    throw new Error("设置已变化，请重新打开后编辑");
  const node = graph.nodes.find((n) => n.id === nodeID);
  const next =
    node?.type === "cinema_studio"
      ? {
          ...graph,
          nodes: graph.nodes.map((n) =>
            n.id === nodeID
              ? {
                  ...n,
                  serviceData: {
                    ...n.serviceData,
                    id: n.id,
                    config: {
                      ...n.serviceData?.config,
                      cinema_kit: readCinemaKit(value),
                    },
                  },
                }
              : n,
          ),
        }
      : updateCinemaSetting(graph, nodeID, editing.kind, value);
  if (!client.canAccept(next)) throw new Error("画布当前不可编辑");
  client.change(next, true);
  const expected = identity(client, nodeID);
  await client.waitForSaved(() => {
    if (
      client.getDocumentEpoch() !== editing.epoch ||
      identity(client, nodeID) !== expected
    )
      throw new Error("设置再次变化，请核对保存结果");
  });
}
export function CanvasCinemaKitNode({
  client,
  nodeID,
}: {
  client: CanvasYjsLiveSession;
  nodeID: string;
}) {
  const view = useSyncExternalStore(
      client.subscribe,
      client.getSnapshot,
      client.getSnapshot,
    ),
    [editing, setEditing] = useState<Editing | null>(null);
  const node = view.document?.nodes.find((n) => n.id === nodeID);
  if (!node) return null;
  let kit: CinemaKit;
  let kind: CinemaKind;
  try {
    kit = readCinemaKit(node.serviceData?.config?.cinema_kit);
    kind = kitKind(kit);
  } catch {
    return (
      <Alert role="alert">
        <AlertDescription>导演工具箱设置无法读取</AlertDescription>
      </Alert>
    );
  }
  const edit = () => {
    if (!view.writable || view.migration || editing) return;
    setEditing({
      kind,
      initial: kit,
      baseline: identity(client, nodeID),
      epoch: client.getDocumentEpoch(),
    });
  };
  return (
    <div
      className="cinema-kit-node"
      data-kind={kind}
      onDoubleClick={(event) => {
        if (!event.currentTarget.contains(event.target as Node)) return;
        event.stopPropagation();
        edit();
      }}
    >
      <CinemaCard kind={kind} kit={kit} />
      {view.writable && !view.migration && (
        <Button
          type="button"
          variant="secondary"
          size="icon-sm"
          className="cinema-card-edit"
          aria-label={`编辑${cinemaLabels[kind]}设置`}
          onPointerDown={(event) => event.stopPropagation()}
          onClick={edit}
        >
          <Pencil />
        </Button>
      )}
      {editing ? (
        <CinemaKitPicker
          kind={editing.kind}
          initial={editing.initial}
          onConfirm={(value) => save(client, nodeID, editing, value)}
          onClose={() => setEditing(null)}
        />
      ) : null}
    </div>
  );
}

function CinemaCard({ kind, kit }: { kind: CinemaKind; kit: CinemaKit }) {
  if (kit.camera) {
    const { body, lens, focal_length, aperture } = kit.camera;
    const asset =
      cinemaPreviewAsset("body", body) ?? cinemaPreviewAsset("body", "自动");
    return (
      <>
        <figure>
          <Image
            unoptimized
            loading="eager"
            src={asset.image}
            width={144}
            height={144}
            draggable={false}
            alt=""
          />
          <figcaption>{body}</figcaption>
        </figure>
        <dl>
          {[
            ["镜头", lens],
            ["焦距", focal_length],
            ["光圈", aperture],
          ].map(([label, value]) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
      </>
    );
  }
  if (kit.palette) {
    const { name, colors, preset } = kit.palette;
    return (
      <>
        <CinemaPreview
          eager
          kind="palette"
          name={preset ?? name}
          colors={colors}
        />
        <div className="cinema-card-palette">
          <Typeset>
            <span>
              主色 <Typeset as="strong">{colors[0]}</Typeset>
            </span>
            <Typeset as="span">{colors.length} 个颜色</Typeset>
          </Typeset>
          <div
            className="cinema-card-colors"
            aria-label={name}
            role="list"
            data-canvas-no-zoom
          >
            {colors.map((color, i) => (
              <span
                key={i}
                role="listitem"
                title={color}
                aria-label={color}
                style={{ backgroundColor: color }}
              />
            ))}
          </div>
        </div>
      </>
    );
  }
  const name = cinemaSummary(kit, kind);
  return (
    <>
      <CinemaPreview eager kind={kind} name={name} />
      <div className="cinema-card-caption">
        <Typeset>{name}</Typeset>
        {kind === "style" && name === "复古对称美学" && (
          <div>
            {["对称构图", "糖果配色", "精确运镜"].map((tag) => (
              <span key={tag}>{tag}</span>
            ))}
          </div>
        )}
      </div>
    </>
  );
}

export function CanvasCinemaKitBar({
  client,
  nodeID,
  motionButtonRef,
}: {
  client: CanvasYjsLiveSession;
  nodeID: string;
  motionButtonRef?: React.Ref<HTMLButtonElement>;
}) {
  const view = useSyncExternalStore(
      client.subscribe,
      client.getSnapshot,
      client.getSnapshot,
    ),
    [editing, setEditing] = useState<Editing | null>(null),
    [error, setError] = useState("");
  const node = view.document?.nodes.find((n) => n.id === nodeID);
  if (!node || !["image", "video"].includes(node.type) || !view.document)
    return null;
  let kit: CinemaKit | undefined;
  try {
    kit = effectiveCinema(view.document, nodeID);
  } catch {
    return (
      <Alert role="alert">
        <AlertDescription>工具箱引用存在冲突，请移除重复连接</AlertDescription>
      </Alert>
    );
  }
  const edit = (kind: CinemaKind): Editing => ({
    kind,
    initial:
      kit?.[kind] !== undefined ? { version: 1, [kind]: kit[kind] } : undefined,
    baseline: identity(client, nodeID),
    epoch: client.getDocumentEpoch(),
  });
  return (
    <Toolbar
      role="toolbar"
      aria-label="导演工具箱"
      className="cinema-kit-bar"
      data-canvas-no-zoom
      data-canvas-shortcuts-ignore
      onPointerDown={(e) => e.stopPropagation()}
      onMouseDown={(e) => e.stopPropagation()}
    >
      {cinemaKinds
        .filter((kind) => cinemaSupports(kind, node.type))
        .map((kind) => {
          const active = kit?.[kind] !== undefined;
          return (
            <span
              className="cinema-kit-entry"
              key={kind}
              data-configured={active || undefined}
            >
              <Button
                ref={kind === "motion" ? motionButtonRef : undefined}
                type="button"
                variant="ghost"
                size="xs"
                className="cinema-kit-option"
                aria-haspopup="dialog"
                aria-label={cinemaLabels[kind]}
                title={active ? cinemaSummary(kit!, kind) : undefined}
                disabled={!view.writable || view.migration}
                onClick={() => setEditing(edit(kind))}
              >
                <CinemaToolMark kind={kind} kit={kit} />
                <Typeset as="span" className="truncate">
                  {active ? cinemaSummary(kit!, kind) : cinemaLabels[kind]}
                </Typeset>
              </Button>
              {active ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  disabled={!view.writable || view.migration}
                  aria-label={`清除${cinemaLabels[kind]}`}
                  onClick={async () => {
                    try {
                      await save(client, nodeID, edit(kind));
                      setError("");
                    } catch (e) {
                      setError((e as Error).message);
                    }
                  }}
                >
                  <X data-icon="inline-start" />
                </Button>
              ) : null}
            </span>
          );
        })}
      <Separator orientation="vertical" />
      <CollapsibleTrigger asChild>
        <Button
          type="button"
          variant="secondary"
          size="icon-xs"
          data-cinema-hide
          aria-label="收起导演工具箱"
          title="收起导演工具箱"
        >
          <ChevronDown data-icon="inline-end" />
        </Button>
      </CollapsibleTrigger>
      {error ? <FeedbackToast message={error} /> : null}
      {editing ? (
        <CinemaKitPicker
          kind={editing.kind}
          initial={editing.initial}
          onConfirm={(value) => save(client, nodeID, editing, value)}
          onClose={() => setEditing(null)}
        />
      ) : null}
    </Toolbar>
  );
}
