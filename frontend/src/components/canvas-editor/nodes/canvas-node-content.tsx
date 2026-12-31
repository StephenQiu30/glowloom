import { Typeset } from "@/components/ui/typeset";
import type { ReactNode } from "react";
import { Group, Image as ImageIcon, Puzzle } from "lucide-react";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
} from "@/components/ui/empty";
import { GenerationResultEmpty } from "@/components/canvas/runtime/components/generation/workspace/generation-result-empty";
import { GenerationPlaceholder } from "@/components/generation/generation-placeholder";
import { getNodeDefinition } from "../lib/node-registry.ts";
import { CanvasNodeType } from "../types/canvas.ts";
import { CanvasAudioPlayer } from "./canvas-audio-player.tsx";
import { CanvasVideoPlayer } from "./canvas-video-player.tsx";
import type { NodeContentRendererProps } from "./canvas-node-batch-frame.tsx";
import { TextContent } from "./canvas-node-text-content.tsx";
import { ImageNodeContent } from "./canvas-node-image-content.tsx";

const mediaPlaceholderDescriptions = {
  [CanvasNodeType.Image]: "输入画面描述，或添加参考图片开始创作",
  [CanvasNodeType.Video]: "输入镜头描述，或添加参考素材开始创作",
  [CanvasNodeType.Audio]: "选中节点，添加已上传的音频素材",
};

function EmptyMediaContent({
  type,
}: {
  type: keyof typeof mediaPlaceholderDescriptions;
}) {
  return (
    <Empty className="canvas-node-placeholder" data-node-type={type}>
      <EmptyHeader>
        <EmptyMedia variant="icon">
          {getNodeDefinition(type)?.icon ?? <ImageIcon />}
        </EmptyMedia>
        <EmptyDescription className="sr-only">
          {mediaPlaceholderDescriptions[type]}
        </EmptyDescription>
      </EmptyHeader>
    </Empty>
  );
}

function EmptyImageContent() {
  return <EmptyMediaContent type={CanvasNodeType.Image} />;
}

function ImageNodeContentWithFallback(props: NodeContentRendererProps) {
  return <ImageNodeContent {...props} emptyFallback={<EmptyImageContent />} />;
}

function VideoNodeContent({ node }: NodeContentRendererProps) {
  if (!node.metadata?.content)
    return <EmptyMediaContent type={CanvasNodeType.Video} />;
  return <CanvasVideoPlayer node={node} />;
}

function AudioNodeContent({ node }: NodeContentRendererProps) {
  const src = node.metadata?.content;
  return src ? (
    <CanvasAudioPlayer key={src} src={src} title={node.title} />
  ) : (
    <EmptyMediaContent type={CanvasNodeType.Audio} />
  );
}

function GroupNodeContent({
  node,
  theme,
  groupChildCount,
}: NodeContentRendererProps) {
  return (
    <div className="pointer-events-none flex h-full w-full p-3">
      <div
        className="flex h-7 max-w-full items-center gap-2 px-1 text-xs font-medium"
        style={{ color: theme.node.text }}
      >
        <Group
          className="size-3.5 shrink-0"
          style={{ color: theme.node.muted }}
        />
        <Typeset as="span" className="truncate">
          {node.title || "组"}
        </Typeset>
        <Typeset
          as="span"
          className="shrink-0 text-xs font-normal"
          style={{ color: theme.node.muted }}
        >
          {`${groupChildCount} 个节点`}
        </Typeset>
      </div>
    </div>
  );
}

function ErrorContent({
  node,
  onRetry,
}: Pick<NodeContentRendererProps, "node" | "theme" | "onRetry">) {
  return (
    <GenerationResultEmpty
      kind={
        node.type === CanvasNodeType.Text
          ? "text"
          : node.type === CanvasNodeType.Video
            ? "video"
            : node.type === CanvasNodeType.Audio
              ? "audio"
              : "image"
      }
      onRetry={onRetry ? () => onRetry(node) : undefined}
    />
  );
}

function MissingPluginContent({
  theme,
  type,
}: Pick<NodeContentRendererProps, "theme"> & { type: string }) {
  return (
    <div
      className="flex h-full w-full flex-col items-center justify-center gap-2 px-4 text-center"
      style={{ color: theme.node.placeholder }}
    >
      <Puzzle className="size-7 opacity-40" />
      <Typeset as="span" variant="body">
        {"缺少插件"}
      </Typeset>
      <Typeset
        as="span"
        className="text-xs opacity-70"
      >{`节点类型“${type}”的插件未安装或未启用`}</Typeset>
    </div>
  );
}

const nodeContentRenderers = {
  [CanvasNodeType.Text]: TextContent,
  [CanvasNodeType.Image]: ImageNodeContentWithFallback,
  [CanvasNodeType.Config]: EmptyImageContent,
  [CanvasNodeType.Video]: VideoNodeContent,
  [CanvasNodeType.Audio]: AudioNodeContent,
  [CanvasNodeType.Group]: GroupNodeContent,
} satisfies Record<
  CanvasNodeType,
  (props: NodeContentRendererProps) => ReactNode
>;

export function NodeContent(props: NodeContentRendererProps) {
  if (props.renderNodeContent) {
    const content = props.renderNodeContent(props.node);
    if (content != null) return content;
  }
  if (props.isBatchRoot && props.node.type === CanvasNodeType.Image)
    return <ImageNodeContentWithFallback {...props} />;
  if (
    props.node.type === CanvasNodeType.Text &&
    props.node.metadata?.texts?.length &&
    (props.node.metadata.status !== "error" ||
      props.node.metadata.texts.some((text) => text.content))
  )
    return <TextContent {...props} />;
  if (props.node.metadata?.status === "loading")
    return <GenerationPlaceholder />;
  if (props.node.metadata?.status === "error")
    return (
      <ErrorContent
        node={props.node}
        theme={props.theme}
        onRetry={props.onRetry}
      />
    );

  const Renderer = nodeContentRenderers[props.node.type as CanvasNodeType];
  if (Renderer) return <Renderer {...props} />;

  // Render plugin nodes with their registered renderer, or show the missing-plugin placeholder.
  const definition = getNodeDefinition(props.node.type);
  if (definition?.Content && props.pluginContext) {
    const PluginContent = definition.Content;
    return <PluginContent ctx={props.pluginContext} />;
  }
  return <MissingPluginContent theme={props.theme} type={props.node.type} />;
}
