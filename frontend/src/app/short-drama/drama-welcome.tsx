"use client";

import { Typeset } from "@/components/ui/typeset";
import { ArrowUpRight } from "lucide-react";
import { BrandMark } from "@/components/brand/brand";
import {
  EmptyState,
  EmptyStateGreeting,
  EmptyStateSuggestion,
  EmptyStateSuggestions,
} from "@/components/ui/assistant-ui/elements/empty-state";

import { continuitySkill } from "@/components/conversations/studio-episodes";
import type { PanelSkill } from "@/components/conversations/conversation-workspace";

type Choice = readonly [
  title: string,
  description: string,
  prompt: string,
  skill: PanelSkill,
];
const idea: Choice = [
  "从一个点子写剧本",
  "说一句故事想法，先整理成短剧设定",
  "请把下面的想法整理成短剧设定，先给出人物、冲突和分集思路。我的想法是",
  { builtinName: "short-drama-develop" },
];
const analysis: Choice = [
  "参考短剧拉片",
  "拆解参考视频的镜头、节奏和反转",
  "请分析我提供的参考视频，按时间列出景别、镜头运动和节奏变化。",
  { builtinName: "short-drama-breakdown" },
];
const scenes: Choice = [
  "剧本拆分镜",
  "把一场戏拆成可以拍摄的镜头",
  "请根据当前剧本拆分镜头，列出每个镜头的景别、画面、动作、对白和时长。",
  { builtinName: "short-drama-storyboard" },
];
const design: Choice = [
  "从角色资产设计开始",
  "从人物小传或参考图设计造型和服装",
  "请根据下面的人物小传或参考图，设计角色形象、服装和道具。",
  { builtinName: "short-drama-assets" },
];
function projectChoices(
  count: number,
  stage: "assets" | "script",
  linked: number,
  hasTask: boolean,
): Choice[] {
  const breakdown: Choice = [
    linked === count ? "查看资产拆解" : linked ? "继续拆解" : "解析剧本资产",
    `从 ${count} 集中选择范围，整理角色、场景和道具`,
    "请按已确认的分集核对资产及原文依据。",
    { builtinName: "drama-scene-assets", includePrompt: true },
  ];
  const review: Choice = [
    "跨集审稿",
    "选择分集，对照原文核对人物、道具和时间线",
    "请对照以下各集原文，核对人物、道具和时间线的衔接。请逐项引用原文，区分矛盾和依据不足。集数为",
    { builtinName: continuitySkill, includePrompt: true },
  ];
  const look: Choice = [
    "角色造型",
    design[1],
    design[2],
    { ...design[3], includePrompt: true },
  ];
  return [
    ...(hasTask ? [] : [breakdown]),
    ...(count > 1 ? [review] : []),
    stage === "assets"
      ? look
      : [
          "剧本拆分镜",
          scenes[1],
          scenes[2],
          { ...scenes[3], includePrompt: true },
        ],
  ];
}
const choices: Record<"script" | "assets" | "episodes" | "edit", Choice[]> = {
  script: [
    idea,
    [
      "小说改编",
      "保留小说主线，把情节改写成分集剧本",
      "请保留原著人物动机，将叙述改写为动作和对白，逐集列出悬念。",
      { builtinName: "novel-outline" },
    ],
    analysis,
    scenes,
  ],
  assets: [
    idea,
    [
      "从上传剧本开始创作",
      "上传完整剧本或大纲，梳理人物和情节",
      "请先分析我上传的剧本，梳理人物关系和故事线，再给出优化建议。",
      { builtinName: "short-drama-review", includePrompt: true },
    ],
    [
      "从爆款短剧复刻开始",
      "参考一部短剧，拆解开场和冲突",
      "请拆解参考短剧的开场、冲突和节奏，围绕我的人物和场景构思原创故事。",
      { builtinName: "short-drama-breakdown", includePrompt: true },
    ],
    [
      "从资产拆解开始",
      "提取全剧角色、场景和道具，整理提示词",
      "请阅读项目剧本，按出现集数整理角色、场景和道具，标注原文依据并给出提示词。",
      { builtinName: "drama-scene-assets", includePrompt: true },
    ],
    design,
  ],
  episodes: [
    [
      "镜头优化",
      "检查景别、运镜和前后镜头的衔接",
      "请根据我选择的分镜，逐个检查构图、运镜和连戏，给出修改建议。",
      { builtinName: "director-master", includePrompt: true },
    ],
    [
      "分镜打分",
      "从叙事、节奏和画面连续性评估分镜",
      "请评估当前分镜的叙事、节奏与画面连续性，给出评分及其依据。",
      { builtinName: "short-drama-review", includePrompt: true },
    ],
    scenes,
    analysis,
  ],
  edit: [
    [
      "剧情粗剪",
      "按故事顺序安排素材与剪辑点",
      "请根据现有剧本和视频素材给出粗剪方案，标注镜头顺序与入出点。",
      { builtinName: "short-drama-edit" },
    ],
    [
      "短剧审片",
      "检查节奏、穿帮和对白衔接",
      "请审看我提供的短剧，标明需要调整的时间点、问题和建议。",
      { builtinName: "short-drama-review", includePrompt: true },
    ],
    [
      "热血燃剪",
      "围绕冲突和情绪高潮编排节奏",
      "请从我提供的镜头中挑选冲突与高潮，设计一版节奏紧凑的剪辑方案。",
      { builtinName: "short-drama-edit", includePrompt: true },
    ],
  ],
};

export function DramaWelcome({
  stage,
  confirmedEpisodes = 0,
  linkedEpisodes = 0,
  currentEpisode,
  hasBookTask = false,
  onChoose,
}: {
  stage: keyof typeof choices;
  confirmedEpisodes?: number;
  linkedEpisodes?: number;
  currentEpisode?: number;
  hasBookTask?: boolean;
  onChoose: (prompt: string, skill: PanelSkill) => void;
}) {
  if (confirmedEpisodes > 0 && (stage === "assets" || stage === "script")) {
    const script = stage === "script";
    const context =
      script && currentEpisode
        ? `正在阅读第 ${currentEpisode} 集`
        : script
          ? "剧本正文"
          : "制作资产库";
    return (
      <EmptyState className="min-h-0 max-w-none flex-1 items-stretch justify-between gap-5 overflow-y-auto overscroll-contain py-2">
        <div className="grid gap-2 px-4 py-3">
          <EmptyStateGreeting className="animate-none text-left text-base font-semibold tracking-normal">
            {hasBookTask
              ? context
              : linkedEpisodes
                ? `${linkedEpisodes} / ${confirmedEpisodes} 集已关联资产`
                : `${confirmedEpisodes} 集正文已导入`}
          </EmptyStateGreeting>
          <Typeset className="text-sm leading-6 text-muted-foreground">
            {script
              ? "在目录里选一集阅读，选中一段原文就能带到这里讨论。"
              : "打开角色可以引用造型。选好要制作的资产后，再加入画布。"}
          </Typeset>
        </div>
        <EmptyStateSuggestions
          role="group"
          aria-label="短剧助手快捷提问"
          className="min-w-0 justify-start gap-1.5 px-1.5"
        >
          {projectChoices(
            confirmedEpisodes,
            stage,
            linkedEpisodes,
            hasBookTask,
          ).map(([name, description, prompt, skill]) => (
            <EmptyStateSuggestion
              key={name}
              aria-label={name + " · " + description}
              title={description}
              className="h-auto min-h-8 max-w-full shrink-0 animate-none rounded-lg border-0 bg-muted px-2.5 py-1.5 whitespace-normal shadow-none transition-colors hover:translate-y-0 hover:bg-accent motion-safe:active:scale-100 pointer-coarse:min-h-11"
              onClick={() => onChoose(prompt, skill)}
            >
              {name}
            </EmptyStateSuggestion>
          ))}
        </EmptyStateSuggestions>
      </EmptyState>
    );
  }
  const options = choices[stage];
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain">
      <EmptyState className="mx-auto my-auto min-h-max shrink-0 items-stretch gap-4 px-2 py-5">
        <div className="flex flex-col items-center gap-3">
          <BrandMark />
          <EmptyStateGreeting className="animate-none text-lg font-semibold tracking-normal">
            和织光短剧助手聊聊
          </EmptyStateGreeting>
        </div>
        <EmptyStateSuggestions
          role="group"
          aria-label="短剧助手快捷提问"
          className="min-w-0 flex-col flex-nowrap gap-1"
        >
          {options.map(([name, description, prompt, skill], index) => (
            <EmptyStateSuggestion
              key={name}
              index={index}
              className="group flex h-auto min-h-14 w-full min-w-0 shrink-0 animate-none items-center gap-2 rounded-xl border-0 bg-transparent px-3 py-2 text-left whitespace-normal shadow-none transition-colors hover:bg-accent focus-visible:ring-ring motion-safe:hover:translate-y-0 motion-safe:active:scale-100 dark:bg-transparent dark:hover:bg-accent"
              onClick={() => onChoose(prompt, skill)}
            >
              <span className="flex min-w-0 flex-1 flex-col items-stretch gap-1 wrap-anywhere">
                <Typeset as="span" variant="label" className="leading-5">
                  {name}
                </Typeset>
                <Typeset as="span" variant="caption" className="leading-4">
                  {description}
                </Typeset>
              </span>
              <ArrowUpRight
                aria-hidden
                className="size-4 shrink-0 text-muted-foreground group-hover:text-foreground"
              />
            </EmptyStateSuggestion>
          ))}
        </EmptyStateSuggestions>
      </EmptyState>
    </div>
  );
}
