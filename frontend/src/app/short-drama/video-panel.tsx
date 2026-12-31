"use client";

import { Typeset } from "@/components/ui/typeset";
import styles from "./project-workspace.module.css";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { FeedbackToast } from "@/components/feedback/feedback-toast";
import { LoadingState } from "@/components/layout/loading-state";

import Link from "next/link";
import dynamic from "next/dynamic";
import { useEffect, useRef, useState } from "react";
import useSWR from "swr";
import useSWRInfinite from "swr/infinite";
import { DEFAULT_PAGE_SIZE } from "@/lib/pagination";
import { getMediaPreview, listMediaAssets } from "@/api/media";
import { isProjectID, type Project } from "@/components/projects/project";
import { ProjectMediaPreview } from "@/components/media/project-media";
import { UploadDialog } from "@/components/media/upload-dialog";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { OptionSelect } from "@/components/ui/option-select";

import {
  emptyPromptDraft,
  type PromptDraft,
} from "@/components/generation/prompt-document";
import { mediaBinding } from "@/components/generation/reference-controls";
import { useScriptWrite } from "./use-script-write";
import { TranslationFields } from "./studio-translation";
import { redrawMarkets, type Translation } from "./studio-input";
import { VideoSegmentFields, type SegmentIntent } from "./video-segment";

const RichGeneration = dynamic(
  () =>
    import("@/components/generation/rich-generation").then(
      (m) => m.RichGeneration,
    ),
  {
    loading: () => (
      <LoadingState className="py-4">正在读取模型和生成配置…</LoadingState>
    ),
  },
);

const referenceInstruction =
  "根据参考视频制作新版本。尽量保持主体、动作和叙事顺序，请按以下要求调整：";
const eligibleVideo = (asset: API.AssetSummary, projectID: string) =>
  isProjectID(asset.id) &&
  asset.project_id === projectID &&
  asset.kind === "video" &&
  ["video/mp4", "video/quicktime"].includes(asset.mime_type ?? "") &&
  Number.isSafeInteger(asset.revision) &&
  asset.revision! > 0 &&
  typeof asset.duration_ms === "number" &&
  asset.duration_ms >= 5000 &&
  asset.duration_ms <= 300000 &&
  typeof asset.byte_size === "number" &&
  asset.byte_size <= 500 * 1024 * 1024;

export function VideoPanel({
  active = true,
  project,
  owner,
  canvas,
  onEdit,
  writable,
  initialInput,
  onConsumed,
  onProgress,
  styleAssets = [],
  onSegment,
  assistantHasDraft = false,
  agentBusy = false,
  onLock,
}: {
  active?: boolean;
  project: Project;
  owner: string;
  canvas: string;
  onEdit?: () => void;
  writable: boolean;
  initialInput?: {
    translation?: Translation;
    file?: File;
    style: string;
    market: string;
    ratio?: string;
    uploadedID?: string;
    draftID?: string;
  };
  styleAssets?: readonly API.AssetSummary[];
  onSegment?: (selection: SegmentIntent) => void;
  assistantHasDraft?: boolean;
  agentBusy?: boolean;
  onLock: (locked: boolean) => void;
  onConsumed?: () => void;
  onProgress?: (progress: {
    uploadedID?: string;
    draftID?: string;
  }) => void | Promise<void>;
}) {
  const [selected, setSelected] = useState<{
    id: string;
    uploaded?: API.AssetSummary;
  }>({ id: initialInput?.uploadedID ?? "" });
  const [translation, setTranslation] = useState(initialInput?.translation);
  const [style, setStyle] = useState(initialInput?.style ?? "");
  const [market, setMarket] = useState(initialInput?.market || "原片语言");
  const [upload, setUpload] = useState(Boolean(writable && initialInput?.file));
  const [initialFile, setInitialFile] = useState(initialInput?.file);
  const [draft, setDraft] = useState<PromptDraft | null>(
    initialInput?.draftID ? emptyPromptDraft() : null,
  );
  const [result, setResult] = useState<string>();
  const [locked, setLocked] = useState(false);
  const closeGuard = useRef<(() => Promise<boolean>) | null>(null);
  const [draftID, setDraftID] = useState(initialInput?.draftID);
  const change = useScriptWrite();
  const media = useSWRInfinite<API.AssetPage & { cursor: string }>(
    (index, previous) =>
      !active || (index > 0 && !previous?.next_cursor)
        ? null
        : [owner, project.id, "production-videos", previous?.next_cursor ?? ""],
    async ([, pid, , cursor]: [string, string, string, string]) => {
      const page = await listMediaAssets({
        pid,
        kind: "video",
        limit: DEFAULT_PAGE_SIZE,
        cursor: cursor || undefined,
      });
      if (
        !Array.isArray(page.items) ||
        (page.next_cursor != null && typeof page.next_cursor !== "string")
      )
        throw new Error("无法读取项目视频");
      return { ...page, cursor };
    },
    { keepPreviousData: true, persistSize: true, revalidateFirstPage: false },
  );
  const pages = media.data ?? [];
  const nextCursor = pages.at(-1)?.next_cursor;
  const hasMore = Boolean(
    nextCursor && !pages.some((page) => page.cursor === nextCursor),
  );
  const videos = new Map<string, API.AssetSummary>();
  for (const page of pages) {
    for (const asset of page.items ?? []) {
      if (asset.id) videos.set(asset.id, asset);
    }
  }
  // A completed upload can sort beyond the pages already loaded.
  if (selected.uploaded && hasMore && !media.error && !videos.has(selected.id))
    videos.set(selected.id, selected.uploaded);
  const restored = useSWR(
    active &&
      selected.id === initialInput?.uploadedID &&
      isProjectID(selected.id) &&
      !videos.has(selected.id)
      ? ([owner, project.id, "studio-video-receipt", selected.id] as const)
      : null,
    async ([, pid, , asset_id]) => {
      const result = await getMediaPreview({ pid, asset_id });
      if (result.asset?.id !== asset_id || !eligibleVideo(result.asset, pid))
        throw new Error("源视频已不可用");
      return result.asset;
    },
  );
  if (restored.data?.id === selected.id && !videos.has(selected.id))
    videos.set(selected.id, restored.data);
  const choices = [...videos.values()].filter((asset) =>
    eligibleVideo(asset, project.id),
  );
  const source = choices.find((asset) => asset.id === selected.id);
  useEffect(() => {
    onLock(locked || change.pending);
    return () => onLock(false);
  }, [onLock, locked, change.pending]);

  function selectSource(asset: API.AssetSummary) {
    if (locked || !eligibleVideo(asset, project.id)) return;
    void change.submit(async () => {
      if (closeGuard.current && !(await closeGuard.current())) return;
      const next = translation
        ? emptyPromptDraft()
        : prompt(
            [
              referenceInstruction,
              `目标市场：${market}`,
              style.trim() && `风格：${style.trim()}`,
            ]
              .filter(Boolean)
              .join("\n"),
          );
      const binding = mediaBinding(
        asset,
        translation ? "dubbing_video" : "reference_video",
      );
      next.mode = translation ? "video_translation" : "omni_reference";
      if (translation) next.params.target_language = translation.target;
      if (initialInput?.ratio) next.params.aspect_ratio = initialInput.ratio;
      const images = translation
        ? []
        : styleAssets
            .filter(
              (image) =>
                image.project_id === project.id && image.kind === "image",
            )
            .map((image) => mediaBinding(image, "reference_image"));
      next.references = [binding, ...images].map((reference, order) => ({
        ...reference,
        order,
      }));
      next.labelState.highWater.video = 1;
      next.labelState.allocations[binding.id] = {
        labelKind: "video",
        ordinal: 1,
      };
      for (const image of images) {
        const ordinal = ++next.labelState.highWater.image;
        next.labelState.allocations[image.id] = { labelKind: "image", ordinal };
      }
      setDraftID(undefined);
      setDraft(next);
      await onProgress?.({ uploadedID: asset.id!, draftID: undefined });
    });
  }

  return (
    <section className="grid min-w-0 gap-4">
      <div className={styles.surface}>
        <Typeset as="h2" variant="body" className="font-semibold">
          {translation ? "视频翻译" : "转绘与后期"}
        </Typeset>
        {writable && (
          <FieldGroup className={styles.videoForm}>
            <Field>
              <FieldLabel htmlFor="short-drama-video">
                {translation ? "翻译" : "转绘"}源视频（MP4 / MOV，5–300 秒）
              </FieldLabel>
              <OptionSelect
                id="short-drama-video"
                value={selected.id}
                className="w-full"
                onValueChange={(id) => setSelected({ id })}
                disabled={locked || change.pending}
                placeholder="选择已上传的项目视频"
                options={[
                  { value: "", label: "选择已上传的项目视频" },
                  ...choices.flatMap((asset) =>
                    asset.id
                      ? [
                          {
                            value: asset.id,
                            label:
                              asset.file_name?.trim() ||
                              `项目视频 · ${asset.id.slice(0, 8)}`,
                          },
                        ]
                      : [],
                  ),
                ]}
              />
              {hasMore && !media.error && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={media.isValidating || locked || change.pending}
                  onClick={() => void media.setSize(media.size + 1)}
                >
                  加载更多视频
                </Button>
              )}
            </Field>
            {translation ? (
              <TranslationFields
                value={translation}
                onChange={setTranslation}
                disabled={locked || change.pending}
              />
            ) : (
              <>
                <Field>
                  <FieldLabel htmlFor="short-drama-market">目标市场</FieldLabel>
                  <OptionSelect
                    id="short-drama-market"
                    value={market}
                    disabled={locked || change.pending}
                    onValueChange={setMarket}
                    options={redrawMarkets.map(([value, label]) => ({
                      value,
                      label,
                    }))}
                  />
                </Field>
                <Field>
                  <FieldLabel htmlFor="short-drama-style">转绘风格</FieldLabel>
                  <Input
                    id="short-drama-style"
                    value={style}
                    maxLength={200}
                    disabled={locked || change.pending}
                    onChange={(event) => setStyle(event.target.value)}
                    placeholder="如复古胶片、二维动画"
                  />
                </Field>
              </>
            )}
            {!translation && source && onSegment && (
              <VideoSegmentFields
                key={source.id + "/" + source.revision}
                source={source}
                market={market}
                style={style}
                onPrepare={onSegment}
                disabled={agentBusy || locked || change.pending}
                hasDraft={assistantHasDraft}
              />
            )}
            <div className={styles.formActions}>
              <Button
                variant="outline"
                disabled={locked || change.pending}
                onClick={() => setUpload(true)}
              >
                上传视频素材
              </Button>
              <Button
                disabled={!source || locked || change.pending}
                onClick={() => {
                  if (source) selectSource(source);
                }}
              >
                {translation ? "准备翻译" : "准备转绘"}
              </Button>
            </div>
          </FieldGroup>
        )}
        {(media.error || restored.error) && (
          <Alert role="alert">
            <AlertDescription>
              无法读取项目视频。{" "}
              <Button
                variant="outline"
                onClick={() => {
                  void media.mutate();
                  void restored.mutate();
                }}
              >
                重试
              </Button>
            </AlertDescription>
          </Alert>
        )}
      </div>
      {change.error && <FeedbackToast message={change.error} />}
      {draft && writable && (
        <RichGeneration
          key={draft.references[0]?.id}
          projectID={project.id}
          presentation="home"
          seed={{
            project,
            capability: translation ? "audio" : "video",
            creationType: translation ? "audio" : "video",
            prompt: "",
            composer: draft,
          }}
          draftID={draftID}
          onDraftReady={(id) => {
            setDraftID(id);
            if (id !== draftID) void onProgress?.({ draftID: id });
          }}
          onLock={setLocked}
          onCloseGuard={(guard) => {
            closeGuard.current = guard;
          }}
          onAdopt={(id, kind) => {
            if (isProjectID(id) && kind === "video") {
              setResult(id);
              onConsumed?.();
              void media.mutate();
            }
          }}
        />
      )}
      {result && (
        <div className="flex max-w-xl flex-col gap-2">
          <Typeset as="h3" className="font-medium">
            生成视频
          </Typeset>
          <div className="aspect-video">
            <ProjectMediaPreview
              projectID={project.id}
              id={result}
              kind="video"
              large
            />
          </div>
        </div>
      )}
      <Card>
        <CardHeader>
          <CardTitle>
            <Typeset as="h3">剪辑和导出</Typeset>
          </CardTitle>
          <CardDescription>在时间线上编排项目素材并导出成片。</CardDescription>
        </CardHeader>
        <CardContent>
          {onEdit ? (
            <Button variant="outline" onClick={onEdit}>
              打开多轨编辑器
            </Button>
          ) : (
            <Button asChild variant="outline">
              <Link href={canvas}>打开短剧画布</Link>
            </Button>
          )}
        </CardContent>
      </Card>
      {upload && (
        <UploadDialog
          projectID={project.id}
          initialFile={initialFile}
          onClose={() => {
            setUpload(false);
            setInitialFile(undefined);
          }}
          onUploaded={async (asset) => {
            await media.mutate();
            if (asset && eligibleVideo(asset, project.id)) {
              setSelected({ id: asset.id!, uploaded: asset });
              await onProgress?.({ uploadedID: asset.id! });
            }
          }}
        />
      )}
    </section>
  );
}

function prompt(text: string): PromptDraft {
  const value = emptyPromptDraft();
  value.document = {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
  };
  return value;
}
