"use client";

import { Check, WandSparkles } from "lucide-react";
import { useRef } from "react";
import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverTrigger,
  PopoverHeader,
  PopoverTitle,
  PopoverDescription,
  PopoverContent,
  PopoverClose,
} from "@/components/ui/popover";
import { Typeset } from "@/components/ui/typeset";
import {
  isSameSkillVersion,
  isVersionedSkill,
  selectSkillVersion,
} from "./conversation-state";
import type { ConversationController } from "./use-conversation";

type Props = {
  skills: API.SkillVersion[];
  applied: API.SkillVersion[];
  conversation: ConversationController;
  automatic?: boolean;
  onReuse?: () => void;
};

export function TurnSkills({
  skills,
  applied,
  conversation: c,
  automatic,
  onReuse,
}: Props) {
  const focusPrompt = useRef(false);
  if (!skills.length) return null;
  return (
    <div
      role="group"
      aria-label={automatic ? "本轮加载的技能" : "本轮选择的技能"}
      className="mb-1 flex max-w-full flex-wrap items-center gap-1"
    >
      {skills.map((skill) => {
        const loaded = applied.some(
          (s) => s.resource_hash === skill.resource_hash,
        );
        const pinned =
          isVersionedSkill(skill) &&
          c.settings?.skills.some((pin) => isSameSkillVersion(pin, skill));
        const canReuse =
          onReuse &&
          isVersionedSkill(skill) &&
          skill.enabled &&
          !pinned &&
          !c.skillsLoading &&
          !c.skillCatalogError &&
          !c.methodFixed &&
          !c.active &&
          c.phase === "idle" &&
          !c.settings.skills.some(
            (item) =>
              item.role || skill.role || item.skill_id === skill.skill_id,
          );
        return (
          <Popover key={skill.resource_hash}>
            <PopoverTrigger asChild>
              <Button
                type="button"
                size="xs"
                variant={automatic ? "ghost" : "outline"}
                className="min-h-6 max-w-full gap-1.5 rounded-md px-2 text-xs shadow-none pointer-coarse:min-h-11"
                aria-label={`查看本轮技能 ${skill.name}`}
              >
                <WandSparkles data-icon="inline-start" />
                <Typeset as="span" className="truncate">
                  {automatic && "已加载 · "}
                  {skill.name}
                </Typeset>
                {!automatic && loaded && (
                  <Check data-icon="inline-end" aria-label="已加载" />
                )}
              </Button>
            </PopoverTrigger>
            <PopoverContent
              align={automatic ? "start" : "end"}
              sideOffset={6}
              collisionPadding={12}
              className="max-h-[var(--radix-popover-content-available-height)] w-[min(18rem,calc(100vw-1.5rem))] overflow-y-auto wrap-anywhere"
              onCloseAutoFocus={(event) => {
                if (focusPrompt.current) {
                  event.preventDefault();
                  focusPrompt.current = false;
                }
              }}
            >
              <PopoverHeader>
                <PopoverTitle>
                  {skill.name}
                  {skill.version === "builtin"
                    ? " · 内置技能"
                    : skill.version && ` · ${skill.version}`}
                </PopoverTitle>
                {skill.description && (
                  <PopoverDescription>{skill.description}</PopoverDescription>
                )}
              </PopoverHeader>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Typeset variant="caption">
                  {loaded ? "本轮已加载" : "已选择，未收到加载回执"}
                </Typeset>
                {pinned ? (
                  <Typeset variant="caption">已在输入框中</Typeset>
                ) : (
                  canReuse && (
                    <PopoverClose asChild>
                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={() => {
                          if (!isVersionedSkill(skill)) return;
                          focusPrompt.current = true;
                          c.changeSettings({
                            ...c.settings,
                            skills: selectSkillVersion(
                              c.settings.skills,
                              skill,
                            ),
                          });
                          onReuse?.();
                        }}
                      >
                        再次使用
                      </Button>
                    </PopoverClose>
                  )
                )}
              </div>
            </PopoverContent>
          </Popover>
        );
      })}
    </div>
  );
}
