"use client";
import { Typeset } from "@/components/ui/typeset";
import Image from "next/image";
import { useLayoutEffect, useRef, useState } from "react";
import { Check, FolderOpen, Upload, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { ProjectAssetDialog } from "@/components/media/project-asset-dialog";
import { UnifiedSubjectMedia } from "@/components/subjects/unified-media";
import type { SelectedSubjectMedia } from "@/components/subjects/unified-contracts";
import type { useSubjectVoiceJob } from "@/components/subjects/unified-voice-job";
import { UnifiedSubjectVoiceControls } from "@/components/subjects/unified-voice-controls";
import { projectSubjectMedia } from "./subject-node-state";
import { SubjectNodeMedia } from "./subject-node-media";
import { characterTemplates, templateImage } from "./character-templates";

type VoiceOwner = ReturnType<typeof useSubjectVoiceJob>;
export type CharacterVoice = {
  name: string;
  media: SelectedSubjectMedia;
} | null;
export function CharacterVoices({
  projectID,
  scopeID,
  disabled,
  voice,
  owner,
  onChange,
}: {
  projectID: string;
  scopeID: string;
  disabled: boolean;
  voice: CharacterVoice;
  owner: VoiceOwner;
  onChange: (voice: CharacterVoice) => void;
}) {
  const [tab, setTab] = useState("音色库");
  const [picker, setPicker] = useState<"assets" | "upload">();
  const [choice, setChoice] = useState("");
  const [sample, setSample] = useState("你好，很高兴与你一起创作。");
  const voices =
    owner.options?.models.flatMap((model) =>
      model.voices.map((voice) => ({
        model,
        voice,
        id: model.release_id + "/" + voice.key,
      })),
    ) ?? [];
  const selected = voices.find((v) => v.id === choice);
  const waiting = owner.active && owner.phase !== "options";
  const unavailable = owner.phase === "unavailable" || owner.phase === "failed";
  return (
    <>
      <Tabs value={tab} onValueChange={setTab}>
        <TabsList>
          {["音色库", "我的音色"].map((name) => (
            <TabsTrigger key={name} value={name}>
              {name}
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>
      {voice && (
        <div className="canvas-character-sample">
          {voice.media.project_id ? (
            <SubjectNodeMedia
              scopeID={scopeID}
              config={{ version: 1 }}
              projectID={projectID}
              label={voice.name}
              media={voice.media}
              interactive
            />
          ) : (
            <UnifiedSubjectMedia
              scopeID={scopeID}
              media={voice.media}
              label={voice.name}
              interactive
            />
          )}
          <Button
            className="ml-auto"
            variant="ghost"
            size="icon-sm"
            aria-label="移除音色"
            disabled={disabled || waiting}
            onClick={() => {
              owner.reset();
              onChange(null);
            }}
          >
            <X />
          </Button>
        </div>
      )}
      {tab === "音色库" ? (
        <>
          {(!owner.options?.available ||
            unavailable ||
            owner.phase === "ready") && (
            <Button
              variant="secondary"
              disabled={disabled || owner.active}
              onClick={() => void owner.browse()}
            >
              {owner.phase === "options" ? "正在读取音色…" : "选择音色"}
            </Button>
          )}
          {owner.phase === "options" && owner.options?.available && (
            <>
              {voices.map(({ id, model, voice }) => (
                <Button
                  key={id}
                  variant={choice === id ? "secondary" : "ghost"}
                  className="w-full justify-start"
                  aria-pressed={choice === id}
                  onClick={() => setChoice(id)}
                >
                  <Typeset as="span" className="truncate">
                    {voice.name}
                  </Typeset>
                  <Typeset
                    as="span"
                    variant="caption"
                    className="ml-auto truncate"
                  >
                    {model.display_name}
                  </Typeset>
                  {choice === id && <Check />}
                </Button>
              ))}
              <Label>试听文本</Label>
              <Textarea
                value={sample}
                maxLength={500}
                aria-label="试听文本"
                onChange={(e) => setSample(e.target.value)}
              />
              <Button
                disabled={!selected || !sample.trim() || disabled}
                onClick={() => {
                  if (selected)
                    void owner.generate(
                      selected.model.release_id,
                      selected.voice.key,
                      Array.from(selected.voice.name).slice(0, 20).join(""),
                      sample,
                    );
                }}
              >
                生成音色
              </Button>
            </>
          )}
          {unavailable || owner.phase === "options" ? (
            owner.error && <Typeset role="status">{owner.error}</Typeset>
          ) : (
            <UnifiedSubjectVoiceControls owner={owner} disabled={disabled} />
          )}
        </>
      ) : (
        <div className="flex flex-wrap gap-2">
          <Button
            variant="secondary"
            disabled={disabled || waiting}
            onClick={() => setPicker("assets")}
          >
            <FolderOpen />
            从资产库选择
          </Button>
          <Button
            variant="secondary"
            disabled={disabled || waiting}
            onClick={() => setPicker("upload")}
          >
            <Upload />
            本地添加
          </Button>
        </div>
      )}
      {picker && (
        <ProjectAssetDialog
          projectID={projectID}
          initialKind="audio"
          allowedKinds={["audio"]}
          canvasPresentation
          selectionLimit={1}
          initialUpload={picker === "upload"}
          confirmLabel="确认"
          onClose={() => setPicker(undefined)}
          onAdd={(assets) => {
            const asset = assets[0],
              media = projectSubjectMedia(asset, projectID);
            if (
              media.kind !== "audio" ||
              !asset.duration_ms ||
              asset.duration_ms < 2000 ||
              asset.duration_ms > 5000
            )
              throw new Error("音色素材时长应为2至5秒");
            owner.reset();
            onChange({
              name: asset.file_name || "音色",
              media: {
                ...media,
                project_id: projectID,
                file_name: asset.file_name ?? "音色",
                mime_type: asset.mime_type ?? "",
              },
            });
            setPicker(undefined);
          }}
        />
      )}
    </>
  );
}

const styles = {
  服装: [
    "藏青工装外套和米白针织衫",
    "鼠尾草绿亚麻围裙和衬衣",
    "暗红色古装长袍和皮护腕",
    "墨绿暗纹旗袍",
    "姜黄色复古夹克和牛仔裤",
  ],
  发型: [
    "花白短发",
    "空气刘海短波波头",
    "黑色长发高束",
    "银灰色低盘发",
    "蓬松高丸子头",
  ],
  外观特征: ["短络腮胡", "自然淡妆", "英气剑眉", "银色耳钉", "自然雀斑"],
} as const;
type StyleCategory = keyof typeof styles;
export type CharacterStyleDraft = {
  tab: StyleCategory;
  selection: Partial<Record<StyleCategory, string>>;
  reference?: { asset: API.AssetSummary; category: StyleCategory };
};

export function CharacterStyleOptions({
  projectID,
  scopeID,
  disabled,
  draft,
  reviewed,
  preparing,
  unsupported,
  onDraft,
  onDesign,
}: {
  projectID: string;
  scopeID: string;
  disabled: boolean;
  draft: CharacterStyleDraft;
  reviewed: boolean;
  preparing: boolean;
  unsupported: boolean;
  onDraft: (next: CharacterStyleDraft) => void;
  onDesign: (text: string, asset?: API.AssetSummary) => void;
}) {
  const { tab, selection, reference } = draft;
  const designButton = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (unsupported)
      designButton.current?.scrollIntoView?.({ block: "nearest" });
  }, [unsupported]);
  const [picker, setPicker] = useState(false);
  const parts = Object.entries(selection)
    .filter(([, value]) => !!value)
    .map(([type, value]) => type + "为" + value);
  if (reference) parts.push("参考图二的" + reference.category);
  return (
    <>
      <Tabs
        value={tab}
        onValueChange={(name) =>
          onDraft({ ...draft, tab: name as StyleCategory })
        }
      >
        <TabsList>
          {Object.keys(styles).map((name) => (
            <TabsTrigger disabled={disabled} value={name} key={name}>
              {name}
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>
      <div className="canvas-character-lookbook">
        {styles[tab].map((title, i) => (
          <Button
            key={title}
            variant="ghost"
            disabled={disabled}
            aria-pressed={selection[tab] === title}
            onClick={() =>
              onDraft({
                ...draft,
                selection: {
                  ...selection,
                  [tab]: selection[tab] === title ? "" : title,
                },
                reference: reference?.category === tab ? undefined : reference,
              })
            }
          >
            <span>
              <Image
                src={templateImage(
                  characterTemplates[i],
                  tab === "服装" ? "full" : "portrait",
                )}
                width={120}
                height={144}
                unoptimized
                alt=""
                draggable={false}
              />
            </span>
            <Typeset as="span">{title}</Typeset>
          </Button>
        ))}
        <Button
          variant="ghost"
          disabled={disabled}
          onClick={() => setPicker(true)}
        >
          <span>
            {reference ? (
              <SubjectNodeMedia
                projectID={projectID}
                scopeID={scopeID}
                label="造型参考"
                media={projectSubjectMedia(reference.asset, projectID)}
                config={{ version: 1 }}
              />
            ) : (
              <Upload />
            )}
          </span>
          <span>{reference ? "更换参考" : "上传参考"}</span>
        </Button>
      </div>
      {reference && (
        <Button
          size="sm"
          variant="ghost"
          disabled={disabled}
          onClick={() => onDraft({ ...draft, reference: undefined })}
        >
          移除上传参考
        </Button>
      )}
      {unsupported && (
        <Typeset variant="caption" role="status" className="text-center">
          暂无支持当前参考的模型
        </Typeset>
      )}
      <Button
        variant="secondary"
        ref={designButton}
        disabled={disabled || !reviewed || !parts.length}
        onClick={() =>
          onDesign(
            "保持图一人物身份和姿势，" + parts.join("，") + "。",
            reference?.asset,
          )
        }
      >
        {preparing ? "准备中…" : "生成新造型"}
      </Button>
      {picker && (
        <ProjectAssetDialog
          projectID={projectID}
          initialKind="image"
          allowedKinds={["image"]}
          selectionLimit={1}
          canvasPresentation
          initialUpload
          confirmLabel="添加参考"
          onClose={() => setPicker(false)}
          onAdd={(assets) => {
            if (projectSubjectMedia(assets[0], projectID).kind !== "image")
              throw new Error("请选择图片");
            onDraft({
              ...draft,
              selection: { ...selection, [tab]: "" },
              reference: { asset: assets[0], category: tab },
            });
            setPicker(false);
          }}
        />
      )}
    </>
  );
}
