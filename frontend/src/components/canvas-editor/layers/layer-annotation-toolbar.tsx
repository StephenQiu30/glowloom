import { ArrowUpRight, Eraser, Pencil, Redo2, Type, Undo2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Slider } from "@/components/ui/slider";
import { Separator } from "@/components/ui/separator";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Toolbar, ToolbarGroup } from "@/components/ui/toolbar";
import { annotationColors, type ArrowStyle } from "./layer-annotation-model";

const drawingTools = [
  { id: "pen", label: "画笔", Icon: Pencil },
  { id: "arrow", label: "箭头", Icon: ArrowUpRight },
  { id: "text", label: "文字", Icon: Type },
  { id: "eraser", label: "橡皮擦", Icon: Eraser },
] as const;
export type AnnotationTool = (typeof drawingTools)[number]["id"] | "";
export const arrowWidths = { 细: 2, 中: 4, 粗: 8 } as const;
const lineStyles = { solid: "实线", dashed: "虚线", dotted: "点线" } as const;

export function LayerAnnotationToolbar({
  tool,
  setTool,
  color,
  setColor,
  size,
  setSize,
  arrowSize,
  setArrowSize,
  style,
  setStyle,
  canUndo,
  canRedo,
  undo,
  redo,
}: {
  tool: AnnotationTool;
  setTool: (tool: AnnotationTool) => void;
  color: string;
  setColor: (color: string) => void;
  size: number;
  setSize: (n: number) => void;
  arrowSize: number;
  setArrowSize: (n: number) => void;
  style: ArrowStyle;
  setStyle: (s: ArrowStyle) => void;
  canUndo: boolean;
  canRedo: boolean;
  undo: () => void;
  redo: () => void;
}) {
  return (
    <div
      className="pointer-events-auto flex max-w-full flex-col items-center gap-1"
      data-canvas-no-zoom
      data-canvas-shortcuts-ignore
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
    >
      <Toolbar
        aria-label="图层标注"
        role="toolbar"
        className="rounded-lg border bg-popover p-1 text-popover-foreground"
      >
        <ToggleGroup
          type="single"
          size="sm"
          aria-label="标注工具"
          value={tool}
          onValueChange={(v) =>
            setTool(drawingTools.find((t) => t.id === v)?.id ?? "")
          }
        >
          {drawingTools.map(({ id, label, Icon }) => (
            <ToggleGroupItem
              key={id}
              value={id}
              aria-label={label}
              title={label}
            >
              <Icon />
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
        <Separator orientation="vertical" />
        <ToolbarGroup appearance="plain">
          <Button
            size="icon-sm"
            variant="ghost"
            title="撤销标注"
            aria-label="撤销标注"
            disabled={!canUndo}
            onClick={undo}
          >
            <Undo2 />
          </Button>
          <Button
            size="icon-sm"
            variant="ghost"
            title="重做标注"
            aria-label="重做标注"
            disabled={!canRedo}
            onClick={redo}
          >
            <Redo2 />
          </Button>
        </ToolbarGroup>
      </Toolbar>
      {tool && tool !== "eraser" && (
        <Toolbar
          role="group"
          aria-label="标注样式"
          className="flex-wrap justify-center rounded-lg border bg-popover p-1 text-popover-foreground"
        >
          <ToggleGroup
            size="sm"
            type="single"
            value={color}
            aria-label="标注颜色"
            onValueChange={(v) => v && setColor(v)}
          >
            {annotationColors.map((c) => (
              <ToggleGroupItem
                key={c.value}
                value={c.value}
                aria-label={c.name}
                title={c.name}
                className="size-6 p-1"
              >
                <span
                  aria-hidden
                  className="size-3 rounded-full border"
                  style={{ backgroundColor: c.value }}
                />
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
          {tool === "pen" && (
            <Slider
              className="w-20"
              aria-label="画笔粗细"
              min={1}
              max={32}
              value={[size]}
              onValueChange={([v]) => setSize(v)}
            />
          )}
          {tool === "arrow" && (
            <>
              <ToggleGroup
                type="single"
                size="sm"
                aria-label="箭头粗细"
                value={String(arrowSize)}
                onValueChange={(v) => v && setArrowSize(Number(v))}
              >
                {Object.entries(arrowWidths).map(([label, v]) => (
                  <ToggleGroupItem
                    key={label}
                    value={String(v)}
                    aria-label={label + "箭头"}
                  >
                    {label}
                  </ToggleGroupItem>
                ))}
              </ToggleGroup>
              <ToggleGroup
                type="single"
                size="sm"
                aria-label="箭头线型"
                value={style}
                onValueChange={(v) => {
                  if (v in lineStyles) setStyle(v as ArrowStyle);
                }}
              >
                {Object.entries(lineStyles).map(([v, label]) => (
                  <ToggleGroupItem key={v} value={v}>
                    {label}
                  </ToggleGroupItem>
                ))}
              </ToggleGroup>
            </>
          )}
        </Toolbar>
      )}
    </div>
  );
}
