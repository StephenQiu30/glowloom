import { useRef, useState } from "react";
import { Check, ChevronLeft, ChevronRight } from "lucide-react";
import type { CreationType } from "@/components/generation/creation-types";
import { ReferenceCover } from "@/components/inspiration/reference-cover";
import { Button } from "@/components/ui/button";
import { Card, CardAction, CardHeader, CardTitle } from "@/components/ui/card";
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
  selected,
  disabled,
  onApply,
}: {
  example: ConversationExample;
  skillDescription?: string;
  selected?: boolean;
  disabled: boolean;
  onApply: () => void;
}) {
  const applyOnClose = useRef(false);
  const action = selected ? "已选用" : "试一试";
  return (
    <Dialog>
      <Card className="h-full gap-2 overflow-hidden pt-0 pb-2">
        <DialogTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            aria-label={`查看${example.name}详情`}
            className={styles.cover}
          >
            <ReferenceCover image={example.cover} />
          </Button>
        </DialogTrigger>
        <CardHeader className="items-center gap-1">
          <CardTitle className="min-w-0 truncate text-sm">
            {example.name}
          </CardTitle>
          <CardAction>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={disabled}
              aria-pressed={selected}
              aria-label={`${action}：${example.name}`}
              onClick={onApply}
            >
              {action}
              {selected && <Check aria-hidden="true" data-icon="inline-end" />}
            </Button>
          </CardAction>
        </CardHeader>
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
                  return (
                    <li key={example.name} className="min-w-0">
                      <ExampleCard
                        example={example}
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
                  className="rounded-full"
                  aria-label="上一组示例"
                  disabled={page === 0}
                  onClick={() => setPage(page - 1)}
                >
                  <ChevronLeft />
                </Button>
                <Button
                  variant="secondary"
                  size="icon"
                  className="rounded-full"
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
      </div>
    </section>
  );
}
