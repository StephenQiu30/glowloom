"use client";

import { Typeset } from "@/components/ui/typeset";
import { useState } from "react";
import { Check, Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { FieldSet } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { checkFlow, type FlowNode } from "./creation-flow";
import type { FlowControl } from "./use-creation-flow";

function nextStep(nodes: FlowNode[], method?: API.SkillVersion): FlowNode {
  let ordinal = 1;
  while (nodes.some((n) => n.id === "s" + ordinal)) ordinal++;
  const last = nodes.at(-1);
  return {
    id: "s" + ordinal,
    task: "",
    title: method?.name ?? "",
    skill: method?.builtin_name ?? "",
    digest: method?.resource_hash ?? "",
    after: last ? [last.id] : [],
  };
}

export function FlowEditor({
  control,
  onClose,
  disabled,
}: {
  control: FlowControl;
  onClose: () => void;
  disabled: boolean;
}) {
  const { flow, methods, issue } = control;
  const firstMethod = methods.find(
    (m) => m.delivery_kind === "text" && !m.required_input,
  );
  const [nodes, update] = useState(
    () => flow?.nodes ?? [nextStep([], firstMethod)],
  );
  const [checked, setChecked] = useState(false);
  const error = issue ?? checkFlow(nodes, methods);
  const amend = (id: string, change: Partial<FlowNode>) =>
    update((prev) => prev.map((n) => (n.id === id ? { ...n, ...change } : n)));
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent
        className="flex max-h-[90dvh] flex-col gap-4 overflow-hidden sm:max-w-xl"
        onKeyDown={(event) => event.stopPropagation()}
      >
        <DialogHeader>
          <DialogTitle>创作流程</DialogTitle>
          <DialogDescription>
            每步只接收前置步骤的结果和本轮输入。发送后会固定当前画布版本。
          </DialogDescription>
        </DialogHeader>
        <div
          className="min-h-0 space-y-4 overflow-y-auto px-1 pb-1"
          aria-label="流程步骤"
        >
          {nodes.map((node, i) => {
            const step = "第 " + (i + 1) + " 步";
            const skill = methods.find(
              (m) =>
                m.builtin_name === node.skill &&
                m.resource_hash === node.digest,
            );
            return (
              <FieldSet key={node.id} className="min-w-0 gap-2">
                <div className="flex items-center gap-2">
                  <Typeset as="span" variant="label" className="shrink-0">
                    {step}
                  </Typeset>
                  <Input
                    value={node.title}
                    maxLength={80}
                    aria-label={step + "名称"}
                    placeholder="步骤名称"
                    className="min-w-0"
                    onChange={(event) =>
                      amend(node.id, { title: event.target.value })
                    }
                  />
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    aria-label={"删除" + step}
                    disabled={nodes.length === 1}
                    onClick={() =>
                      update((rows) =>
                        rows
                          .filter((n) => n.id !== node.id)
                          .map((n) => ({
                            ...n,
                            after: n.after.filter((id) => id !== node.id),
                          })),
                      )
                    }
                  >
                    <Trash2 />
                  </Button>
                </div>
                <NativeSelect
                  className="w-full"
                  aria-label={step + "方法"}
                  value={skill?.builtin_name ?? ""}
                  onChange={(event) => {
                    const next = methods.find(
                      (m) => m.builtin_name === event.target.value,
                    );
                    if (next)
                      amend(node.id, {
                        skill: next.builtin_name!,
                        digest: next.resource_hash!,
                        ...(!node.title || node.title === skill?.name
                          ? { title: next.name ?? "" }
                          : {}),
                      });
                  }}
                >
                  {!skill && (
                    <NativeSelectOption disabled value="">
                      {node.skill ? "重新选择方法" : "选择方法"}
                    </NativeSelectOption>
                  )}
                  {methods.map((m) => (
                    <NativeSelectOption
                      key={m.builtin_name}
                      value={m.builtin_name}
                    >
                      {m.name}
                      {m.delivery_kind === "canvas-cards" ||
                      m.delivery_kind === "canvas-scene"
                        ? " · 写入画布"
                        : m.required_input === "single_image_flow"
                          ? " · 待批准"
                          : ""}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
                {skill?.required_input === "single_image_flow" && (
                  <Typeset variant="caption">
                    请在本轮消息里写明只生成一张图片。批准报价后才会生成。
                  </Typeset>
                )}
                <Textarea
                  aria-label={step + "任务"}
                  value={node.task}
                  placeholder="这一步要完成什么？"
                  rows={2}
                  maxLength={2000}
                  onChange={(event) =>
                    amend(node.id, { task: event.target.value })
                  }
                />
                {nodes.length > 1 && (
                  <div
                    role="group"
                    aria-label={step + "前置步骤"}
                    className="flex flex-wrap items-center gap-1 text-xs"
                  >
                    <Typeset as="span" className="text-muted-foreground">
                      前置步骤
                    </Typeset>
                    {nodes.map((target, k) => {
                      if (target.id === node.id) return null;
                      const selected = node.after.includes(target.id);
                      return (
                        <Button
                          key={target.id}
                          type="button"
                          aria-pressed={selected}
                          variant={selected ? "secondary" : "outline"}
                          size="sm"
                          className="max-w-full"
                          onClick={() =>
                            amend(node.id, {
                              after: selected
                                ? node.after.filter((id) => id !== target.id)
                                : [...node.after, target.id],
                            })
                          }
                        >
                          {selected && <Check aria-hidden="true" />}
                          <Typeset as="span" className="truncate">
                            {k + 1} · {target.title}
                          </Typeset>
                        </Button>
                      );
                    })}
                  </div>
                )}
              </FieldSet>
            );
          })}
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={nodes.length >= 6}
            onClick={() =>
              update((current) => [...current, nextStep(current, firstMethod)])
            }
          >
            <Plus />
            添加步骤
          </Button>
        </div>
        {(checked || issue) && error && (
          <Typeset variant="body" role="alert" className="text-destructive">
            {error}
          </Typeset>
        )}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose}>
            取消
          </Button>
          <Button
            type="button"
            disabled={disabled || !!issue}
            onClick={() => {
              if (error) {
                setChecked(true);
                return;
              }
              control.apply(nodes);
              onClose();
            }}
          >
            用于本轮
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
