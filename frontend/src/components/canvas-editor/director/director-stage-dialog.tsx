"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, Sparkles } from "lucide-react";
import { cn } from "cn";
import type { RequestContext } from "@/lib/request";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  FieldGroup,
  Field,
  FieldLabel,
  FieldError,
  FieldDescription,
} from "@/components/ui/field";
import { Textarea } from "@/components/ui/textarea";
import { Input } from "@/components/ui/input";
import { Progress } from "@/components/ui/progress";
import { OptionSelect } from "@/components/ui/option-select";
import { Spinner } from "@/components/ui/spinner";
import { type Director, directorRatioOptions } from "./director-model";
import {
  buildDirectorStage,
  StagePlanError,
  reviewStagePlan,
  type StagePlan,
  type StageSettings,
} from "./director-stage";
import type { StageProgress } from "./director-stage-inference";
import {
  StageReferencePicker,
  type StageReference,
} from "./director-stage-reference";
import { StageReview, StagePreview } from "./director-stage-review";

type Props = {
  scene: Director;
  stale: boolean;
  projectID: string;
  context: RequestContext;
  documentEpoch: string | null;
  onClose: () => void;
  onApply: (stage: Director) => void;
};

export function DirectorStageDialog({
  scene,
  stale,
  projectID,
  context,
  documentEpoch,
  onClose,
  onApply,
}: Props) {
  const dynamic = scene.mode === "dynamic";
  const [prompt, setPrompt] = useState("");
  const [reference, setReference] = useState<StageReference | null>(null);
  const [loadingReference, setLoadingReference] = useState(false);
  const [actor, setActor] = useState<StageSettings["actor"]>("detailed");
  const [ratio, setRatio] = useState(scene.aspect_ratio || "16:9");
  const [duration, setDuration] = useState(
    String(scene.shots.find((s) => s.id === scene.active_shot_id)!.duration),
  );
  const [plan, setPlan] = useState<StagePlan | null>(null);
  const [progress, setProgress] = useState<StageProgress | null>(null);
  const [error, setError] = useState("");
  const request = useRef<AbortController | null>(null);
  useEffect(
    () => () => {
      if (reference) URL.revokeObjectURL(reference.url);
    },
    [reference],
  );
  useEffect(() => {
    const abort = () => request.current?.abort();
    context.signal.addEventListener("abort", abort, { once: true });
    if (stale) abort();
    return () => {
      context.signal.removeEventListener("abort", abort);
      abort();
    };
  }, [context, stale]);
  const invalidDuration = !(+duration >= 0.1 && +duration <= 3600);
  const preview = useMemo(() => {
    if (!plan || invalidDuration || stale) return null;
    try {
      return {
        stage: buildDirectorStage({ ...scene, aspect_ratio: ratio }, plan, {
          actor,
          prompt,
          duration: Number(duration),
        }),
      };
    } catch (cause) {
      return {
        error:
          cause instanceof StagePlanError
            ? cause.message
            : "暂时无法预览，请调整方案或刷新后重试",
      };
    }
  }, [scene, plan, prompt, actor, duration, ratio, stale, invalidDuration]);
  function cancel() {
    request.current?.abort();
    request.current = null;
    setProgress(null);
  }
  async function generate() {
    if (
      stale ||
      loadingReference ||
      request.current ||
      (!reference && !prompt.trim()) ||
      !context.isCurrent()
    )
      return;
    const job = new AbortController();
    request.current = job;
    setError("");
    setProgress({ phase: "download" });
    let loaded = false;
    try {
      const { planDirectorStage } = await import("./director-stage-inference");
      const answer = await planDirectorStage(
        prompt,
        reference?.blob ?? null,
        job.signal,
        (p) => {
          loaded = p.phase === "inference";
          if (request.current === job) setProgress(p);
        },
      );
      if (!job.signal.aborted && context.isCurrent())
        setPlan(reviewStagePlan(answer, dynamic));
    } catch (cause) {
      if (!job.signal.aborted) {
        if (!loaded)
          setError("搭景模型加载失败，请检查网络和浏览器可用空间后重试");
        else
          setError(
            cause instanceof StagePlanError
              ? cause.message
              : "本机搭景未完成，请精简场景或更换参考图后重试",
          );
      }
    } finally {
      if (request.current === job) {
        request.current = null;
        setProgress(null);
      }
    }
  }
  const warning = stale
    ? "场景或编辑权限已变化，请关闭后重新搭景"
    : preview?.error || error;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent
        className={cn(
          "flex max-h-[90dvh] flex-col overflow-y-auto sm:max-w-xl",
          plan && "sm:max-w-4xl",
        )}
        data-canvas-no-zoom
        data-canvas-shortcuts-ignore
        onPointerDown={(e) => e.stopPropagation()}
        onKeyDown={(e) => e.stopPropagation()}
      >
        <DialogHeader>
          <DialogTitle>{plan ? "确认搭景方案" : "AI 搭景"}</DialogTitle>
          <DialogDescription>
            {plan
              ? `将新增 ${plan.布景.length} 个物件和一个镜头，保留原有物件和机位${scene.lights.length ? "及灯光" : ""}。`
              : "描述场景或选择参考图，使用内置模型搭建可编辑的 3D 场景。"}
          </DialogDescription>
        </DialogHeader>
        <div
          className={cn(
            "grid min-w-0 grid-cols-1 gap-5",
            plan && "md:grid-cols-2",
          )}
        >
          <FieldGroup className="min-w-0 gap-4">
            {plan ? (
              preview?.stage && (
                <StagePreview
                  scene={preview.stage}
                  context={context}
                  documentEpoch={documentEpoch}
                  projectID={projectID}
                  onError={() =>
                    setError("无法显示 3D 预览，请检查图形加速或刷新后重试")
                  }
                />
              )
            ) : (
              <Field>
                <FieldLabel htmlFor="director-stage-prompt">
                  场景描述
                </FieldLabel>
                <Textarea
                  id="director-stage-prompt"
                  rows={4}
                  maxLength={800}
                  value={prompt}
                  disabled={!!progress || stale}
                  placeholder={
                    dynamic
                      ? "描述场景、人物走位和运镜，也可以粘贴分镜脚本"
                      : "描述想要搭建的场景和人物位置，支持通过参考图创建"
                  }
                  onChange={(e) => {
                    setPrompt(e.target.value);
                    setError("");
                  }}
                />
                <StageReferencePicker
                  reference={reference}
                  projectID={projectID}
                  onChange={(value) => {
                    setReference(value);
                    setError("");
                  }}
                  disabled={!!progress || stale}
                  onLoading={setLoadingReference}
                />
              </Field>
            )}
            <div className="flex flex-wrap gap-3">
              <Field className="min-w-24 flex-1">
                <FieldLabel htmlFor="stage-actor">人物模型</FieldLabel>
                <OptionSelect
                  id="stage-actor"
                  label="人物模型"
                  className="w-full"
                  value={actor}
                  disabled={!!progress || stale}
                  onValueChange={(v) =>
                    setActor(v === "simple" ? "simple" : "detailed")
                  }
                  options={[
                    { value: "simple", label: "简易人模" },
                    { value: "detailed", label: "精细人模" },
                  ]}
                />
              </Field>
              <Field className="min-w-24 flex-1">
                <FieldLabel htmlFor="stage-ratio">画幅比例</FieldLabel>
                <OptionSelect
                  id="stage-ratio"
                  label="画幅比例"
                  className="w-full"
                  value={ratio}
                  disabled={!!progress || stale}
                  onValueChange={setRatio}
                  options={directorRatioOptions.map(([value, label]) => ({
                    value,
                    label,
                  }))}
                />
              </Field>
              {dynamic && (
                <Field
                  className="min-w-24 flex-1"
                  data-invalid={invalidDuration}
                >
                  <FieldLabel htmlFor="stage-duration">时长（秒）</FieldLabel>
                  <Input
                    id="stage-duration"
                    type="number"
                    min={0.1}
                    max={3600}
                    step={0.1}
                    aria-invalid={invalidDuration}
                    value={duration}
                    onChange={(e) => setDuration(e.target.value)}
                    disabled={!!progress || stale}
                  />
                  {invalidDuration && (
                    <FieldError>请输入 0.1 至 3600 秒</FieldError>
                  )}
                </Field>
              )}
            </div>
            {!plan && !progress && (
              <FieldDescription>
                Qwen3.5 在本机运行，首次需下载约 {reference ? 679 : 563}{" "}
                MB。描述和图片仅在本机推理，确认后保存场景和描述。
              </FieldDescription>
            )}
            {progress && (
              <div role="status" className="flex flex-col gap-2 text-sm">
                <span className="flex items-center gap-2">
                  <Spinner />
                  {progress.phase === "inference"
                    ? "正在编排场景…"
                    : `正在加载本地模型${progress.percent === undefined ? "…" : " " + progress.percent + "%"}`}
                </span>
                {progress.phase === "download" &&
                  progress.percent !== undefined && (
                    <Progress
                      value={progress.percent}
                      aria-label="搭景模型下载进度"
                      aria-valuenow={progress.percent}
                    />
                  )}
              </div>
            )}
          </FieldGroup>
          {plan && (
            <StageReview
              plan={plan}
              lighting={!scene.lights.length}
              dynamic={dynamic}
              onChange={(value) => {
                setPlan(value);
                setError("");
              }}
            />
          )}
        </div>
        {warning && <FieldError>{warning}</FieldError>}
        <DialogFooter>
          {plan && (
            <Button
              variant="ghost"
              onClick={() => {
                setPlan(null);
                setError("");
              }}
            >
              <ArrowLeft data-icon="inline-start" />
              修改描述
            </Button>
          )}
          <Button variant="outline" onClick={progress ? cancel : onClose}>
            {progress ? "停止搭景" : "取消"}
          </Button>
          {plan ? (
            <Button
              disabled={stale || !preview?.stage}
              onClick={() => {
                if (!preview?.stage) return;
                try {
                  onApply(preview.stage);
                } catch (cause) {
                  setError(
                    cause instanceof Error
                      ? cause.message
                      : "未能保存场景，请重新搭景",
                  );
                }
              }}
            >
              应用到导演台
            </Button>
          ) : (
            <Button
              disabled={
                stale ||
                !!progress ||
                loadingReference ||
                (!prompt.trim() && !reference) ||
                invalidDuration
              }
              onClick={generate}
            >
              <Sparkles data-icon="inline-start" />
              生成 3D 场景
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
