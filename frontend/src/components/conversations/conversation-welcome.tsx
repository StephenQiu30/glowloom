import { RevealTitle } from "@/components/motion";
import SpotlightCard from "@/components/ui/react-bits/SpotlightCard";
import { useRef, useState } from "react";
import { Check, ChevronLeft, ChevronRight } from "lucide-react";
import type { CreationType } from "@/components/generation/creation-types";
import { ReferenceCover } from "@/components/inspiration/reference-cover";
import {
  EmptyState,
  EmptyStateGreeting,
} from "@/components/ui/assistant-ui/elements/empty-state";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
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
  skillDescription,
  agent,
  selected,
  disabled,
  onApply,
}: {
  example: ConversationExample;
  skillDescription?: string;
  agent: boolean;
  selected?: boolean;
  disabled: boolean;
  onApply: () => void;
}) {
  const applyOnClose = useRef(false);
  const action = selected ? "已选用" : "试一试";
  return (
    <Dialog>
      <SpotlightCard className="h-full rounded-xl p-0">
        <Card
          size="sm"
          className={
            agent
              ? "relative h-full gap-0 overflow-visible bg-transparent py-0 ring-0"
              : "relative h-full gap-0 overflow-visible bg-transparent pt-0 ring-0"
          }
        >
          <div className={styles.cover} data-agent-example={agent || undefined}>
            <DialogTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                aria-label={`查看${example.name}详情`}
                className="static h-auto w-full rounded-t-xl rounded-b-none p-0 after:absolute after:inset-0 after:z-10"
              >
                <span className="relative aspect-video w-full overflow-hidden rounded-[inherit]">
                  <ReferenceCover image={example.cover} />
                </span>
              </Button>
            </DialogTrigger>
            <CardHeader className={styles.caption}>
              <div className="min-w-0">
                <CardTitle
                  className="truncate text-sm leading-5"
                  title={example.name}
                >
                  {example.name}
                </CardTitle>
              </div>
              <CardAction className="relative z-20 self-end">
                <Button
                  type="button"
                  variant="secondary"
                  className="h-7 rounded-lg max-md:min-h-11 pointer-coarse:min-h-11"
                  size="sm"
                  disabled={disabled}
                  aria-pressed={selected}
                  aria-description={
                    agent
                      ? selected === undefined
                        ? "填入示例提示词"
                        : "选用技能"
                      : undefined
                  }
                  aria-label={`${action}：${example.name}`}
                  onClick={onApply}
                >
                  {action}
                  {selected && (
                    <Check aria-hidden="true" data-icon="inline-end" />
                  )}
                </Button>
              </CardAction>
            </CardHeader>
          </div>
          {!agent && (
            <CardContent className="pt-3 pb-1">
              <CardDescription className="line-clamp-2 min-h-10 text-xs leading-5 wrap-anywhere">
                {skillDescription || example.description}
              </CardDescription>
            </CardContent>
          )}
        </Card>
      </SpotlightCard>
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
  const examples: ConversationExample[] =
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
      className="@container flex min-h-0 flex-1 flex-col overflow-y-auto px-1"
      aria-labelledby="conversation-welcome-title"
    >
      <EmptyState className="m-auto max-w-(--conversation-column) shrink-0 gap-5 py-3 md:gap-10 md:pt-6 md:pb-[clamp(1.5rem,100dvh-41rem,7.75rem)]">
        <EmptyStateGreeting
          id="conversation-welcome-title"
          className="font-normal tracking-normal"
        >
          <RevealTitle text="你好，想创作什么？" />
        </EmptyStateGreeting>
        {examples.length > 0 && (
          <div className={styles.gallery}>
            <ul key={page} className={styles.starters} aria-label="创作示例">
              {examples
                .slice(page * pageSize, (page + 1) * pageSize)
                .map((example) => {
                  const matches =
                    mode === "agent"
                      ? available.filter(
                          (skill) =>
                            skill.name === example.name ||
                            (example.builtinName &&
                              skill.builtin_name === example.builtinName),
                        )
                      : [];
                  const chosen = matches.find((skill) =>
                    selected.some((pin) => isSameSkillVersion(pin, skill)),
                  );
                  const skill =
                    chosen ??
                    matches.find(
                      (match) =>
                        example.builtinName &&
                        match.builtin_name === example.builtinName,
                    ) ??
                    matches[0];
                  return (
                    <li key={example.name} className="min-w-0">
                      <ExampleCard
                        example={example}
                        agent={mode === "agent"}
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
                aria-label="创作示例翻页"
              >
                <Button
                  variant="secondary"
                  size="icon"
                  className="rounded-full max-md:size-11 pointer-coarse:size-11"
                  aria-label="上一组示例"
                  disabled={page === 0}
                  onClick={() => setPage(page - 1)}
                >
                  <ChevronLeft />
                </Button>
                <Button
                  variant="secondary"
                  size="icon"
                  className="rounded-full max-md:size-11 pointer-coarse:size-11"
                  aria-label="下一组示例"
                  disabled={page === lastPage}
                  onClick={() => setPage(page + 1)}
                >
                  <ChevronRight />
                </Button>
              </div>
            )}
          </div>
        )}
      </EmptyState>
    </section>
  );
}
