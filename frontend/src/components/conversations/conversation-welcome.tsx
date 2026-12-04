import { useRef, useState } from "react";
import { Check, ChevronLeft, ChevronRight } from "lucide-react";
import type { CreationType } from "@/components/generation/creation-types";
import { ReferenceCover } from "@/components/inspiration/reference-cover";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardDescription, CardTitle } from "@/components/ui/card";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import {
  conversationExamples,
  type ConversationExample,
} from "./conversation-examples";
import type { ConversationSkillPin } from "./conversation-context";
import { isSameSkillVersion, isVersionedSkill } from "./conversation-state";
import styles from "./conversation-welcome.module.css";

function ExampleCard({
  example,
  badge,
  skillDescription,
  selected,
  disabled,
  onApply,
}: {
  example: ConversationExample;
  badge: string;
  skillDescription?: string;
  selected?: boolean;
  disabled: boolean;
  onApply: () => void;
}) {
  const applyOnClose = useRef(false);
  const action = selected ? "已选用" : "试一试";
  return (
    <Dialog>
      <Card className="relative isolate h-full gap-0 rounded-xl bg-card py-0 ring-0">
        <DialogTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            aria-label={`查看${example.name}详情`}
            className="absolute inset-0 z-10 size-full rounded-[inherit] p-0 hover:bg-transparent dark:hover:bg-transparent"
          />
        </DialogTrigger>
        <div className={styles.cover}>
          <ReferenceCover image={example.cover} />
          <div className={styles.caption}>
            <Badge
              variant="secondary"
              className="h-4 w-fit rounded-sm border-0 bg-black/40 px-1.5 text-[10px] font-normal text-white"
            >
              {badge}
            </Badge>
            <div className="flex items-center justify-between gap-2">
              <CardTitle className="min-w-0 truncate text-sm font-medium text-white">
                {example.name}
              </CardTitle>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="relative z-20 h-7 rounded-md border-white/60 bg-black/20 px-2 text-xs text-white hover:bg-black/40 hover:text-white dark:border-white/60 dark:bg-black/20 dark:hover:bg-black/40"
                disabled={disabled}
                aria-pressed={selected}
                aria-label={`${action}：${example.name}`}
                onClick={onApply}
              >
                {action}
                {selected && (
                  <Check aria-hidden="true" data-icon="inline-end" />
                )}
              </Button>
            </div>
          </div>
        </div>
        <div className="px-3 py-3.5">
          <CardDescription className="line-clamp-2 min-h-10 text-xs leading-5">
            {skillDescription || example.description}
          </CardDescription>
        </div>
      </Card>
      <DialogContent
        className="max-h-[85dvh] overflow-y-auto sm:max-w-lg"
        onCloseAutoFocus={(event) => {
          if (applyOnClose.current) {
            event.preventDefault();
            applyOnClose.current = false;
            onApply();
          }
        }}
      >
        <div className="relative aspect-video overflow-hidden rounded-lg">
          <ReferenceCover image={example.cover} />
        </div>
        <DialogHeader>
          <DialogTitle>{example.name}</DialogTitle>
          <DialogDescription>
            {skillDescription || example.prompt}
          </DialogDescription>
        </DialogHeader>
        <DialogClose asChild>
          <Button
            className="justify-self-end"
            disabled={disabled}
            onClick={() => {
              applyOnClose.current = true;
            }}
          >
            {action}
          </Button>
        </DialogClose>
      </DialogContent>
    </Dialog>
  );
}

export function ConversationWelcome({
  mode,
  skills,
  selected,
  disabled,
  onSelect,
}: {
  mode: CreationType;
  skills: API.SkillVersion[];
  selected: ConversationSkillPin[];
  disabled: boolean;
  onSelect: (prompt: string, skill?: ConversationSkillPin) => void;
}) {
  const [page, setPage] = useState(0);
  const examples =
    mode === "agent" || mode === "image" || mode === "video"
      ? conversationExamples[mode]
      : [];
  const available = skills
    .filter(isVersionedSkill)
    .filter((skill) => skill.enabled);
  const pageSize = 3;
  const lastPage = Math.ceil(examples.length / pageSize) - 1;
  return (
    <section
      className="flex min-h-0 flex-1 flex-col overflow-y-auto"
      aria-labelledby="conversation-welcome-title"
    >
      <div className={styles.content}>
        <h1
          id="conversation-welcome-title"
          className="text-center text-display font-normal"
        >
          你好，想创作什么？
        </h1>
        {examples.length > 0 && (
          <div className={styles.gallery}>
            <ul key={page} className={styles.starters} aria-label="创作示例">
              {examples
                .slice(page * pageSize, (page + 1) * pageSize)
                .map((example) => {
                  const matches =
                    mode === "agent"
                      ? available.filter((skill) => skill.name === example.name)
                      : [];
                  const chosen = matches.find((skill) =>
                    selected.some((pin) => isSameSkillVersion(pin, skill)),
                  );
                  const skill = chosen ?? matches[0];
                  const badge =
                    mode === "agent"
                      ? skill
                        ? "热门技能"
                        : "创作灵感"
                      : mode === "image"
                        ? "图片示例"
                        : "视频示例";
                  return (
                    <li key={example.name} className="min-w-0">
                      <ExampleCard
                        example={example}
                        badge={badge}
                        skillDescription={skill?.description?.trim()}
                        selected={skill ? Boolean(chosen) : undefined}
                        disabled={disabled}
                        onApply={() => onSelect(example.prompt, skill)}
                      />
                    </li>
                  );
                })}
            </ul>
            {lastPage > 0 && (
              <div
                className={styles.pagination}
                role="group"
                aria-label="图片示例翻页"
              >
                <Button
                  variant="secondary"
                  size="icon"
                  className="rounded-full"
                  aria-label="上一组图片示例"
                  disabled={page === 0}
                  onClick={() => setPage(page - 1)}
                >
                  <ChevronLeft />
                </Button>
                <Button
                  variant="secondary"
                  size="icon"
                  className="rounded-full"
                  aria-label="下一组图片示例"
                  disabled={page === lastPage}
                  onClick={() => setPage(page + 1)}
                >
                  <ChevronRight />
                </Button>
              </div>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
