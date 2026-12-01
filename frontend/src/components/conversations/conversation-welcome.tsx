import Image from "next/image";
import { cn } from "cn";
import { Check, Play } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  CardDescription,
  CardHeader,
  CardTitle,
  Card,
} from "@/components/ui/card";

import type { ConversationSkillPin } from "./conversation-context";
import { isSameSkillVersion, isVersionedSkill } from "./conversation-state";
import styles from "./conversation-welcome.module.css";

const starters = [
  {
    name: "叙事短片导演分镜",
    cover: "/design/reference/moonlight-whale.png",
    hasVideo: true,
    description:
      "以导演分镜方法论产出叙事短片：导演意图书、九宫分镜表与镜头节奏。",
    prompt:
      "请根据我提供的故事大纲或主题，按导演分镜方法论输出叙事短片方案，包含导演意图书、九宫分镜表与镜头时长规划。先给出方案，等待我确认。",
  },
  {
    name: "系列套图生成",
    cover: "/design/reference/amber-perfume.png",
    hasVideo: false,
    description: "围绕同一角色或产品，制作风格一致的系列图片。",
    prompt:
      "请根据我提供的产品或参考图，设计一组风格统一的图片方案，说明共同的视觉风格及每张图的构图和提示词。先给出方案，等待我确认。",
  },
  {
    name: "爆款电商短视频题材创意",
    cover: "/design/reference/cobalt-headphones.png",
    hasVideo: true,
    description: "整理商品卖点，生成短视频创意与拍摄提纲。",
    prompt:
      "请根据我提供的商品与目标受众，提出三组电商短视频创意，分别给出开场钩子、主卖点和镜头结构。若信息不足，请先向我提问。",
  },
] as const;

export function ConversationWelcome({
  skills,
  showStarters = true,
  selected,
  disabled,
  onSelect,
}: {
  skills: API.SkillVersion[];
  showStarters?: boolean;
  selected: ConversationSkillPin[];
  disabled: boolean;
  onSelect: (prompt: string, skill?: ConversationSkillPin) => void;
}) {
  const available = skills
    .filter(isVersionedSkill)
    .filter((skill) => skill.enabled);
  const recommended = available
    .filter((skill) => skill.builtin_name)
    .slice(0, 3);
  return (
    <section
      className="min-h-0 flex-1 overflow-y-auto"
      aria-labelledby="conversation-welcome-title"
    >
      <div
        className={cn(
          styles.content,
          "mx-auto flex w-full max-w-[820px] flex-col",
          showStarters
            ? styles.withStarters
            : "md:pt-[clamp(4rem,calc(30dvh-2.5rem),18rem)]",
        )}
      >
        <h1
          id="conversation-welcome-title"
          className={cn(
            styles.heading,
            "text-center font-medium tracking-tight",
          )}
        >
          你好，想创作什么？
        </h1>
        {showStarters && (
          <ul
            className={cn(
              styles.starters,
              "grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3",
            )}
            aria-label="创作示例"
          >
            {starters.map(({ name, cover, hasVideo, description, prompt }) => {
              const matches = available.filter((skill) => skill.name === name);
              const chosen = matches.find((skill) =>
                selected.some((pin) => isSameSkillVersion(pin, skill)),
              );
              const skill = chosen ?? matches[0];
              const action = chosen ? "已选用" : "试一试";
              return (
                <li key={name} className="min-w-0">
                  <Card
                    data-variant="media"
                    className="group/starter h-full gap-0 overflow-hidden rounded-xl border border-border/70 bg-card p-0 transition-colors hover:border-border hover:bg-accent/30"
                  >
                    <div
                      className={cn(
                        styles.cover,
                        "relative overflow-hidden bg-muted",
                      )}
                    >
                      <Image
                        src={cover}
                        alt=""
                        fill
                        sizes="(min-width: 1060px) 264px, (min-width: 768px) 30vw, 46vw"
                        className="object-cover transition-transform duration-300 group-hover/starter:scale-[1.03]"
                      />
                      <div
                        aria-hidden="true"
                        className="pointer-events-none absolute inset-x-0 bottom-0 h-20 bg-gradient-to-t from-card via-card/70 to-transparent"
                      />
                      {hasVideo ? (
                        <span
                          aria-hidden="true"
                          className="absolute top-2.5 right-2.5 z-10 inline-flex size-6 items-center justify-center rounded-full bg-background/60 text-foreground backdrop-blur-xs"
                        >
                          <Play className="size-3 fill-current" />
                        </span>
                      ) : null}
                      <div className="absolute inset-x-0 bottom-0 z-10 flex flex-col gap-1.5 px-3 pt-4 pb-2.5">
                        <Badge
                          variant="secondary"
                          className="h-5 w-fit rounded-md bg-background/70 px-1.5 text-[11px] font-normal text-foreground/90 backdrop-blur-xs"
                        >
                          热门技能
                        </Badge>
                        <div className="flex items-center justify-between gap-2">
                          <CardTitle className="min-w-0 truncate text-[13px] leading-snug font-medium text-foreground">
                            {name}
                          </CardTitle>
                          <Button
                            type="button"
                            variant={chosen ? "secondary" : "outline"}
                            size="sm"
                            className="h-6.5 shrink-0 rounded-md border-border/80 bg-background/55 px-2.5 text-xs backdrop-blur-xs hover:bg-background/85"
                            disabled={disabled}
                            aria-label={`${action}：${name}`}
                            aria-pressed={skill ? Boolean(chosen) : undefined}
                            title={action}
                            onClick={() => onSelect(prompt, skill)}
                          >
                            <span>{action}</span>
                            {chosen ? <Check data-icon="inline-end" /> : null}
                          </Button>
                        </div>
                      </div>
                    </div>
                    <CardHeader className="px-3 pt-2 pb-3">
                      <CardDescription className="line-clamp-2 text-xs leading-relaxed">
                        {description}
                      </CardDescription>
                    </CardHeader>
                  </Card>
                </li>
              );
            })}
          </ul>
        )}
        {showStarters && recommended.length > 0 ? (
          <div
            className="flex flex-wrap justify-center gap-2 pb-2"
            aria-label="推荐技能"
            role="group"
          >
            {recommended.map((skill) => {
              const isSelected = selected.some((pin) =>
                isSameSkillVersion(pin, skill),
              );
              return (
                <Button
                  key={skill.skill_id}
                  type="button"
                  size="sm"
                  variant={isSelected ? "secondary" : "outline"}
                  className={cn(
                    "rounded-full px-3.5",
                    !isSelected &&
                      "bg-card/60 text-muted-foreground hover:bg-accent hover:text-foreground",
                  )}
                  disabled={disabled}
                  aria-pressed={isSelected}
                  onClick={() => onSelect("", skill)}
                >
                  <span>
                    <span aria-hidden="true">/ </span>
                    {skill.name}
                  </span>
                </Button>
              );
            })}
          </div>
        ) : null}
      </div>
    </section>
  );
}
