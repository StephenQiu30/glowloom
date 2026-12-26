import { emptyPromptDraft } from "@/components/generation/prompt-document";
import { createCanvasNode } from "@/components/canvas-editor/lib/canvas-node-factory.ts";
import { useState } from "react";
import {
  ChevronLeft,
  ChevronRight,
  AudioLines,
  BookOpen,
  Box,
  Clapperboard,
  ImageIcon,
  LayoutPanelTop,
  Plus,
  Sun,
  UserRound,
  Video,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardHeader, CardTitle, CardContent } from "@/components/ui/card";

const groups = [
  {
    title: "创建角色",
    cover: "digital-human",
    actions: [
      [Plus, "新建角色节点", "subject", ""],
      [
        UserRound,
        "角色设定卡",
        "image",
        "同一角色的正面、侧面、背面全身设定图，保持五官、服装和身材比例一致。",
      ],
      [
        LayoutPanelTop,
        "角色服化道",
        "image",
        "拆解角色的服装、妆发和随身道具，分区展示材质和配色。",
      ],
      [
        ImageIcon,
        "参考图建角色",
        "image",
        "根据参考图设计角色，保留人物面部特征和服装细节。",
      ],
    ],
  },
  {
    title: "创建场景",
    cover: "image-outpaint",
    actions: [
      [Plus, "新建场景节点", "image", ""],
      [
        LayoutPanelTop,
        "场景设定板",
        "image",
        "用全景、俯视图和细节特写呈现同一场景，保持空间布局一致。",
      ],
      [
        Sun,
        "昼夜天气变体",
        "image",
        "固定构图，展示同一场景的晴天、雨天、黄昏和夜晚。",
      ],
      [
        ImageIcon,
        "无人物空镜",
        "image",
        "电影感环境空镜，保留场景细节，画面中不出现人物。",
      ],
    ],
  },
] as const;
const actions = [
  [BookOpen, "创作剧本", "text", ""],
  [
    LayoutPanelTop,
    "分镜故事板",
    "image",
    "按剧情顺序绘制连续分镜故事板，保持人物和场景一致。",
  ],
  [Box, "3D导演台", "director", ""],
  [Clapperboard, "多轨剪辑器", "timeline", ""],
  [ImageIcon, "生成图片", "image", ""],
  [Video, "生成视频", "video", ""],
  [AudioLines, "生成音频", "audio", ""],
] as const;
type Action =
  (typeof actions)[number] | (typeof groups)[number]["actions"][number];
const tools = [
  [
    "角色造型拆解",
    "digital-human",
    "将参考角色的发型、妆容、衣着和配饰分区展示。",
  ],
  ["景别拓展", "image-outpaint", "以参考图为基础，补全远景、中景和近景。"],
  ["连续分镜设计", "video-remake", "将参考画面延展为动作连贯的六格分镜。"],
  [
    "光影变化",
    "image-relight",
    "保持主体一致，分别呈现自然光、侧逆光和夜景灯光。",
  ],
  ["多角度展示", "image-view-control", "从正面、侧面和背面展示同一主体。"],
  ["道具设计", "layer-separation", "为角色设计配套道具并展示材质和结构细节。"],
] as const;
export function DramaStart({
  onCreate,
}: {
  onCreate: (type: Action[2], title: string, prompt: string) => void;
}) {
  const [page, setPage] = useState(0);
  const [hidden, setHidden] = useState(false);
  if (hidden) return null;
  function entry([Icon, title, type, prompt]: Action, standalone = false) {
    return (
      <Button
        key={title}
        variant={standalone ? "outline" : "ghost"}
        className={
          standalone
            ? "h-11 justify-start rounded-xl bg-card"
            : "h-10 w-full justify-start"
        }
        onClick={() => onCreate(type, title, prompt)}
      >
        <Icon data-icon="inline-start" />
        {title}
      </Button>
    );
  }
  return (
    <div className="@container pointer-events-none absolute inset-x-0 top-16 bottom-20 z-10 flex items-center justify-center px-4">
      <section
        aria-label="快速新建节点"
        className="pointer-events-auto relative max-h-full w-full max-w-186 overflow-auto overscroll-contain rounded-2xl"
      >
        <Button
          className="absolute top-0 right-0"
          size="icon-sm"
          variant="ghost"
          aria-label="关闭快速新建"
          onClick={() => setHidden(true)}
        >
          <X />
        </Button>
        <h2 className="mb-8 text-center text-xl font-medium sm:text-2xl">
          选择起点，开启短剧创作
        </h2>
        <div className="grid gap-3 @2xl:grid-cols-3">
          {groups.map((group) => (
            <Card
              key={group.title}
              className="relative gap-2 overflow-hidden rounded-2xl shadow-none"
            >
              <CardHeader>
                <CardTitle className="text-sm font-normal text-muted-foreground">
                  {group.title}
                </CardTitle>
              </CardHeader>
              <CardContent className="px-2">
                {group.actions.map((action) => entry(action))}
              </CardContent>
              <div
                aria-hidden="true"
                className="absolute -bottom-4 left-1/2 hidden h-24 w-36 -translate-x-1/2 rotate-6 rounded-xl bg-cover bg-center @2xl:block"
                style={{
                  backgroundImage:
                    "url(/design/tools/" + group.cover + ".webp)",
                }}
              />
            </Card>
          ))}
          <div className="grid gap-3">
            {actions.map((action) => entry(action, true))}
          </div>
        </div>
        <div className="mt-8 flex items-center gap-1">
          <h3 className="mr-auto text-sm text-muted-foreground">
            试试这些工具
          </h3>
          <Button
            variant="ghost"
            size="icon-sm"
            disabled={page === 0}
            aria-label="上一页工具"
            onClick={() => setPage(page - 1)}
          >
            <ChevronLeft />
          </Button>
          <Button
            variant="ghost"
            size="icon-sm"
            disabled={(page + 1) * 3 >= tools.length}
            aria-label="下一页工具"
            onClick={() => setPage(page + 1)}
          >
            <ChevronRight />
          </Button>
        </div>
        <div className="mt-2 grid gap-3 @2xl:grid-cols-3">
          {tools.slice(page * 3, page * 3 + 3).map(([label, cover, prompt]) => (
            <Button
              key={label}
              variant="ghost"
              className="h-auto min-w-0 justify-start text-left"
              onClick={() => onCreate("image", label, prompt)}
            >
              <span
                aria-hidden="true"
                className="h-9 w-16 shrink-0 rounded-md bg-cover bg-center"
                style={{
                  backgroundImage: "url(/design/tools/" + cover + ".webp)",
                }}
              />
              <span className="min-w-0">
                {label}
                <span className="block truncate text-xs font-normal text-muted-foreground">
                  {prompt}
                </span>
              </span>
            </Button>
          ))}
        </div>
      </section>
    </div>
  );
}

export function createDramaStartNode(
  type: Action[2],
  title: string,
  prompt: string,
) {
  const node = createCanvasNode(
    type,
    { x: 0, y: 0 },
    prompt ? { prompt } : undefined,
  );
  if (prompt && type === "image") {
    // 与 canvas-inputs 一致，保留编辑器草稿中的空模型和模式。
    const composer = emptyPromptDraft();
    composer.document.content = [
      {
        type: "paragraph",
        content: [{ type: "text", text: prompt }],
      },
    ];
    node.serviceData = {
      id: node.id,
      node_type: type,
      node_action: "resource",
      config: { draft: { composer: composer as API.PromptDraft } },
    };
  }
  if (prompt || title === "新建场景节点")
    node.title = title === "新建场景节点" ? "场景" : title;
  return node;
}
