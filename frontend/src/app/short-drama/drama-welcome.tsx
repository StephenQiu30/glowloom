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
    [
      "从角色资产设计开始",
      "从人物小传或参考图设计造型和服装",
      "请根据下面的人物小传或参考图，设计角色形象、服装和道具。",
      { builtinName: "short-drama-assets" },
    ],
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
  onChoose,
}: {
  stage: keyof typeof choices;
  onChoose: (prompt: string, skill: PanelSkill) => void;
}) {
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain">
      <EmptyState className="mx-auto my-auto min-h-max shrink-0 items-stretch gap-5 px-3 py-6">
        <div className="flex flex-col items-center gap-3">
          <BrandMark />
          <EmptyStateGreeting className="text-lg font-semibold tracking-normal">
            和织光短剧助手聊聊
          </EmptyStateGreeting>
        </div>
        <EmptyStateSuggestions
          role="group"
          aria-label="短剧助手快捷提问"
          className="flex-col flex-nowrap gap-1"
        >
          {choices[stage].map(([name, description, prompt, skill], index) => (
            <EmptyStateSuggestion
              key={name}
              index={index}
              className="group flex w-full min-w-0 items-center gap-3 rounded-xl border-0 bg-transparent px-3 py-2.5 text-left transition-colors duration-200 hover:translate-y-0 hover:bg-accent focus-visible:ring-ring dark:bg-transparent dark:hover:bg-accent"
              onClick={() => onChoose(prompt, skill)}
            >
              <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                <Typeset as="span" variant="label">
                  {name}
                </Typeset>
                <Typeset as="span" variant="caption" className="leading-5">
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
