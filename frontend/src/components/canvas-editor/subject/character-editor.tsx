"use client";

import { Typeset } from "@/components/ui/typeset";
import { useEffect, useRef, useState } from "react";
import {
  AudioLines,
  ChevronLeft,
  Columns2,
  Pencil,
  PersonStanding,
  Redo2,
  ScanFace,
  Shirt,
  Undo2,
  X,
} from "lucide-react";
import { downloadMediaOriginal } from "@/api/media";
import { modelsForCreation } from "@/components/generation/creation-contract";
import { acceptsReferenceImages } from "@/components/generation/reference-mode";
import { readProjectModelCatalog } from "@/lib/project-model-catalog";
import { FeedbackToast } from "@/components/feedback/feedback-toast";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { Slider } from "@/components/ui/slider";
import { Tabs, TabsTrigger, TabsList } from "@/components/ui/tabs";
import type { CanvasYjsLiveSession } from "@/components/canvas/yjs-live-session";
import {
  selectedSubjectMedia,
  subjectError,
  type UnifiedSubject,
} from "@/components/subjects/unified-contracts";
import { UnifiedSubjectEditor } from "@/components/subjects/unified-editor";
import { useSubjectVoiceJob } from "@/components/subjects/unified-voice-job";
import {
  saveUnifiedSubject,
  type SubjectSaveOperation,
} from "@/components/subjects/save-unified-subject";
import { useRequestDialogContext } from "@/hooks/use-request-dialog-context";
import { RequestError } from "@/lib/request";
import { isLibraryRole, type StudioRole } from "./character-gallery";
import {
  CharacterStyleOptions,
  type CharacterStyleDraft,
  CharacterVoices,
  type CharacterVoice,
} from "./character-options";
import {
  CharacterGenerationDialog,
  type CharacterSource,
} from "./character-generation-dialog";
import { projectSubjectMedia } from "./subject-node-state";
import { selectBoundMedia, copyName } from "./character-command";
import {
  characterFile,
  importCharacterFiles,
  readBoundImage,
  readCharacterImage,
  type CharacterUpload,
} from "./character-materials";
import {
  characterViews,
  characterViewNames,
  templateImage,
} from "./character-templates";
import {
  renderCharacter,
  retouchControls,
  type Adjustments,
  type Geometry,
} from "./character-retouch";
import { CharacterDetection } from "./character-landmarks";
import "./character-editor.css";

type Props = {
  client: CanvasYjsLiveSession;
  projectID: string;
  actorID: string;
  scopeID: string;
  role: StudioRole;
  checkOwner: () => void;
  onBack: () => void;
  onClose: () => void;
  onSaved: (subject: UnifiedSubject) => void;
};
type Frame = { image: HTMLImageElement; geometry: Geometry; index: number };
const sections = [
  ["面部精修", ScanFace],
  ["身体", PersonStanding],
  ["服装造型", Shirt],
  ["音色", AudioLines],
] as const;
const faceTabs = ["脸型", "美颜", "眉眼", "鼻子", "嘴唇"] as const;
const emptyGeometry: Geometry = { faces: [], bodies: [] };
const hasEdits = (values: Adjustments) => Object.values(values).some(Boolean);
function needsChange(frame: Frame, values: Adjustments) {
  return !!(
    (frame.geometry.faces.length &&
      faceTabs.some((tab) =>
        retouchControls[tab].some((c) => values[c.label]),
      )) ||
    (frame.geometry.bodies.length &&
      retouchControls.身体.some((c) => values[c.label]))
  );
}

export function CharacterEditor(props: Props) {
  if (isLibraryRole(props.role) && props.role.primary.kind === "video")
    return (
      <UnifiedSubjectEditor
        actorID={props.actorID}
        scopeID={props.scopeID}
        initial={props.role}
        onClose={props.onBack}
        onSaved={props.onSaved}
      />
    );
  return <ImageEditor {...props} />;
}
function ImageEditor({
  client,
  role,
  projectID,
  actorID,
  scopeID,
  checkOwner,
  onBack,
  onClose,
  onSaved,
}: Props) {
  const { lifetime, current, context } = useRequestDialogContext(
    onClose,
    scopeID,
  );
  const own = isLibraryRole(role);
  const [name, setName] = useState(own ? role.name : copyName(role.name));
  const [originalName, setOriginalName] = useState<string>();
  const renaming = originalName !== undefined;
  const renameButton = useRef<HTMLButtonElement>(null);
  function finishRename(reason: "cancel" | "apply" | "blur") {
    if (originalName === undefined) return;
    setName(reason === "cancel" ? originalName : name.trim() || originalName);
    setOriginalName(undefined);
    if (reason !== "blur") {
      requestAnimationFrame(() =>
        renameButton.current?.focus({ preventScroll: true }),
      );
    }
  }
  const [section, setSection] =
    useState<(typeof sections)[number][0]>("面部精修");
  const [faceTab, setFaceTab] = useState<(typeof faceTabs)[number]>("美颜");
  const [frames, setFrames] = useState<Frame[]>([]);
  const [status, setStatus] = useState("正在读取角色图片…");
  const [error, setError] = useState("");
  const [reload, retry] = useState(0);
  const [history, setHistory] = useState<Adjustments[]>([{}]);
  const [cursor, setCursor] = useState(0);
  const [live, updateLive] = useState<Adjustments | null>(null);
  const [compare, setCompare] = useState(false);
  const [operation, setOperation] = useState<"save" | "design">();
  const saving = !!operation;
  const [unsupportedLook, setUnsupportedLook] = useState(false);
  const [retrySave, setRetrySave] = useState(false);
  const [reviewed, setReviewed] = useState(false);
  const [voice, setVoice] = useState<CharacterVoice>(() =>
    own && role.voice
      ? {
          name: role.voice.name,
          media: selectedSubjectMedia(role, role.voice.media),
        }
      : null,
  );
  const voiceJob = useSubjectVoiceJob({
    actorID,
    scopeID,
    onReady: (name, media) => setVoice({ name, media }),
  });
  const [styleDraft, setStyleDraft] = useState<CharacterStyleDraft>({
    tab: "服装",
    selection: {},
  });
  const [design, setDesign] = useState<{
    source: CharacterSource;
    prompt: string;
  }>();
  const [replacement, setReplacement] = useState<API.AssetSummary>();
  const [settings, setSettings] = useState(false);
  const canvas = useRef<HTMLCanvasElement>(null);
  const lock = useRef(false);
  const pending = useRef<SubjectSaveOperation | null>(null);
  const prepared = useRef(new Map<string, CharacterUpload>());
  const values = live ?? history[cursor];
  const faceMode = section === "面部精修";
  const frame = faceMode
    ? (frames.find(
        (frame) => frame.index === 1 && frame.geometry.faces.length,
      ) ?? frames[0])
    : frames[0];
  const effective = hasEdits(values);
  const changes =
    !own ||
    name.trim() !== role.name ||
    effective ||
    !!replacement ||
    (voice?.media.asset_id ?? null) !==
      (own ? (role.voice?.media.asset_id ?? null) : null);
  const voicePending = voiceJob.active && voiceJob.phase !== "options";
  const frozen = saving || retrySave;
  const needsUpload = !own || effective;
  useEffect(() => {
    if (!current) return;
    const controller = new AbortController();
    const { signal } = context.withSignal(controller.signal);
    const detector = new CharacterDetection();
    async function load() {
      try {
        const results: Frame[] = [];
        const media = own ? [role.primary, ...role.references] : [];
        const count = own ? Math.min(3, media.length) : 3;
        for (let index = 0; index < count; index++) {
          if (
            own &&
            index > 0 &&
            !media[index].file_name.includes(
              characterViewNames[characterViews[index]],
            )
          )
            continue;
          const image =
            index === 0 && replacement
              ? await readReplacement(replacement, projectID, signal)
              : own
                ? await readBoundImage(role, media[index], signal)
                : await readCharacterImage(
                    templateImage(role, characterViews[index]),
                    signal,
                  );
          if (signal.aborted) return;
          results.push({ index, image, geometry: emptyGeometry });
        }
        if (signal.aborted) return;
        setFrames(results);
        setStatus("正在定位面部和身体…");
        for (const frame of [...results].sort(
          (a, b) => Number(b.index === 1) - Number(a.index === 1),
        )) {
          const geometry = await detector.detect(
            frame.image,
            frame.index === 1,
          );
          if (signal.aborted) return;
          setFrames((previous) =>
            previous.map((item) =>
              item.index === frame.index ? { ...item, geometry } : item,
            ),
          );
        }
        setStatus("");
      } catch {
        if (!signal.aborted) {
          setStatus("");
          setError("未能载入精修素材，请重试。");
        }
      } finally {
        detector.close();
      }
    }
    void load();
    return () => {
      controller.abort();
      detector.close();
    };
  }, [context, current, own, projectID, role, reload, replacement]);
  useEffect(() => {
    if (!frame || design || settings) return;
    const request = requestAnimationFrame(() => {
      if (!canvas.current) return;
      try {
        renderCharacter(
          canvas.current,
          frame.image,
          frame.geometry,
          compare ? {} : values,
          true,
        );
      } catch {
        setError("图片预览失败，请重新打开角色");
      }
    });
    return () => cancelAnimationFrame(request);
  }, [frame, values, compare, design, settings]);
  function commit(next: Adjustments) {
    updateLive(null);
    if (JSON.stringify(next) === JSON.stringify(history[cursor])) return;
    const items = [...history.slice(0, cursor + 1), next].slice(-81);
    setHistory(items);
    setCursor(items.length - 1);
  }
  function selectStep(index: number) {
    if (index < 0 || index >= history.length) return;
    updateLive(null);
    setCursor(index);
  }
  async function filesFor(items: Frame[]) {
    const files: CharacterUpload[] = [];
    for (const item of items) {
      const key = JSON.stringify([replacement?.id, name, item.index, values]);
      let preparedFile = prepared.current.get(key);
      if (!preparedFile) {
        const output = document.createElement("canvas");
        renderCharacter(output, item.image, item.geometry, values);
        preparedFile = await characterFile(
          output,
          name.trim() + "_" + characterViewNames[characterViews[item.index]],
        );
        prepared.current.set(key, preparedFile);
      }
      files.push(preparedFile);
    }
    return files;
  }
  async function run(
    kind: "save" | "design",
    action: (signal: AbortSignal) => Promise<void>,
  ) {
    const signal = lifetime.current;
    if (!signal || signal.aborted || lock.current) return;
    lock.current = true;
    setOperation(kind);
    setError("");
    try {
      checkOwner();
      await action(signal);
    } catch (e) {
      if (signal.aborted) return;
      if (
        e instanceof RequestError &&
        e.status >= 400 &&
        e.status < 500 &&
        !pending.current?.saved
      )
        pending.current = null;
      setRetrySave(!!pending.current);
      setError(
        e instanceof RequestError
          ? subjectError(e)
          : e instanceof Error
            ? e.message
            : "保存失败，请重试",
      );
    } finally {
      lock.current = false;
      if (signal.aborted && context.isCurrent())
        setRetrySave(!!pending.current);
      setOperation(undefined);
    }
  }
  function designFrom(prompt: string, reference?: API.AssetSummary) {
    void run("design", async (signal) => {
      if (!reviewed) throw new Error("请先确认素材使用权限");
      setUnsupportedLook(false);
      const catalog = await readProjectModelCatalog(
        { project_id: projectID, capability: "image.generate", limit: 100 },
        { signal },
      );
      signal.throwIfAborted();
      checkOwner();
      if (
        !modelsForCreation(catalog, "image", { allowImageLayers: false }).some(
          (model) => acceptsReferenceImages(model, reference ? 2 : 1),
        )
      ) {
        setUnsupportedLook(true);
        return;
      }
      const [grant] = await importCharacterFiles(
        projectID,
        await filesFor([frames[0]]),
        reviewed,
        signal,
        checkOwner,
      );
      if (signal.aborted) return;
      setDesign({
        prompt,
        source: {
          primary: projectSubjectMedia(grant.asset, projectID),
          references: reference
            ? [projectSubjectMedia(reference, projectID)]
            : [],
        },
      });
    });
  }
  function save() {
    void run("save", async (signal) => {
      if (!pending.current) {
        const title = name.trim();
        if (!title || Array.from(title).length > 20)
          throw new Error("请输入 1 至 20 个字符");
        if (needsUpload && !reviewed) throw new Error("请先确认素材使用权限");
        const media: API.MediaSelection[] = own
          ? [role.primary, ...role.references].map(selectBoundMedia)
          : [];
        if (replacement)
          media[0] = {
            asset_id: projectSubjectMedia(replacement, projectID).asset_id,
            project_id: projectID,
          };
        const changed = frames.filter(
          (item) => !own || needsChange(item, values),
        );
        if (changed.length) {
          const grants = await importCharacterFiles(
            projectID,
            await filesFor(changed),
            reviewed,
            signal,
            checkOwner,
          );
          changed.forEach(({ index }, i) => {
            media[index] = {
              asset_id: grants[i].asset.id,
              project_id: projectID,
            };
          });
        }
        checkOwner();
        if (signal.aborted || !media[0]) throw new Error("请先确认角色立绘");
        pending.current = {
          key: crypto.randomUUID(),
          context: context.signal,
          id: own ? role.id : undefined,
          body: {
            name: title,
            expected_revision: own ? role.revision : 0,
            description: own ? role.description : "",
            type: "character",
            primary: media[0],
            references: media.slice(1),
            ...(voice
              ? {
                  voice: {
                    name: voice.name,
                    asset_id: voice.media.asset_id,
                    project_id: voice.media.project_id,
                    binding_id: voice.media.bound?.bindingID,
                  },
                }
              : {}),
          },
        };
      }
      const saved = await saveUnifiedSubject(
        pending.current,
        scopeID,
        signal,
        context.isCurrent,
      );
      if (!signal.aborted && saved) {
        checkOwner();
        onSaved(saved);
      }
    });
  }
  if (!current) return null;
  if (settings && own)
    return (
      <UnifiedSubjectEditor
        actorID={actorID}
        scopeID={scopeID}
        initial={role}
        onClose={() => setSettings(false)}
        onSaved={onSaved}
      />
    );
  if (design)
    return (
      <CharacterGenerationDialog
        client={client}
        projectID={projectID}
        scopeID={scopeID}
        source={design.source}
        prompt={design.prompt}
        onBack={() => setDesign(undefined)}
        onClose={onClose}
        onAdopt={(asset) => {
          checkOwner();
          setStatus("正在读取新造型…");
          setReplacement(asset);
          setFrames([]);
          setDesign(undefined);
          setHistory([{}]);
          setCursor(0);
          updateLive(null);
          setSection("身体");
        }}
      />
    );
  const available = faceMode
    ? !!frame?.geometry.faces.length
    : !!frame?.geometry.bodies.length;
  const controls = retouchControls[faceMode ? faceTab : "身体"];
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !saving) onClose();
      }}
    >
      <DialogContent
        className="canvas-character-dialog canvas-character-edit"
        showCloseButton={false}
        aria-describedby={undefined}
        data-canvas-no-zoom
        data-canvas-shortcuts-ignore
        onInteractOutside={(e) => e.preventDefault()}
        onEscapeKeyDown={(event) => {
          if (!renaming) return;
          event.preventDefault();
          if (!event.isComposing && event.keyCode !== 229)
            finishRename("cancel");
        }}
      >
        <header>
          <Button
            size="icon"
            variant="ghost"
            disabled={saving}
            aria-label="返回"
            onClick={onBack}
          >
            <ChevronLeft />
          </Button>
          <DialogTitle className={renaming ? "sr-only" : "truncate"}>
            {name || "精修角色"}
          </DialogTitle>
          {renaming ? (
            <Input
              autoFocus
              aria-label="角色名称"
              className="max-w-56"
              onFocus={(e) => e.target.select()}
              onChange={(e) =>
                setName(Array.from(e.target.value).slice(0, 20).join(""))
              }
              value={name}
              onBlur={() => finishRename("blur")}
              onKeyDown={(event) => {
                if (
                  event.nativeEvent.isComposing ||
                  event.keyCode === 229 ||
                  event.key !== "Enter"
                )
                  return;
                event.preventDefault();
                finishRename("apply");
              }}
            />
          ) : (
            <Button
              variant="ghost"
              size="icon"
              disabled={frozen}
              ref={renameButton}
              aria-label="编辑角色名称"
              onClick={() => setOriginalName(name)}
            >
              <Pencil />
            </Button>
          )}
          <Button
            variant="ghost"
            className="ml-auto"
            size="icon"
            disabled={saving}
            aria-label="关闭"
            onClick={onClose}
          >
            <X />
          </Button>
        </header>
        <section className="canvas-character-workspace">
          <nav aria-label="精修选项">
            {sections.map(([title, Icon]) => (
              <Button
                key={title}
                variant="ghost"
                aria-pressed={section === title}
                onClick={() => setSection(title)}
                disabled={frozen}
              >
                <Icon />
                {title}
              </Button>
            ))}
          </nav>
          <div className="canvas-character-preview">
            <canvas
              ref={canvas}
              role="img"
              aria-label={compare ? "原图" : "角色精修预览"}
              hidden={!frame}
            />
            {status && <Typeset role="status">{status}</Typeset>}
            {error && !frames.length && (
              <Button
                onClick={() => {
                  setError("");
                  setStatus("正在读取角色…");
                  retry((n) => n + 1);
                }}
              >
                重试
              </Button>
            )}
          </div>
          <aside key={section} className="canvas-character-options">
            {section === "音色" ? (
              <CharacterVoices
                projectID={projectID}
                scopeID={scopeID}
                disabled={frozen}
                owner={voiceJob}
                voice={voice}
                onChange={setVoice}
              />
            ) : section === "服装造型" ? (
              <CharacterStyleOptions
                projectID={projectID}
                scopeID={scopeID}
                disabled={frozen || !!status || !frame || voicePending}
                draft={styleDraft}
                reviewed={reviewed}
                preparing={operation === "design"}
                unsupported={unsupportedLook}
                onDraft={(next) => {
                  setUnsupportedLook(false);
                  setStyleDraft(next);
                }}
                onDesign={designFrom}
              />
            ) : (
              <>
                {faceMode && (
                  <Tabs
                    value={faceTab}
                    onValueChange={(v) => setFaceTab(v as typeof faceTab)}
                  >
                    <TabsList>
                      {faceTabs.map((tab) => (
                        <TabsTrigger key={tab} value={tab}>
                          {tab}
                        </TabsTrigger>
                      ))}
                    </TabsList>
                  </Tabs>
                )}
                {!status && !available && (
                  <Typeset role="status">
                    未识别到清晰的{faceMode ? "面部" : "身体"}，请更换图片。
                  </Typeset>
                )}
                {controls.map(({ label, min, max }) => {
                  const value = values[label] ?? 0;
                  return (
                    <div key={label} className="canvas-character-control">
                      <div>
                        <Typeset as="span">{label}</Typeset>
                        <Button
                          variant="ghost"
                          size="sm"
                          disabled={frozen || !available}
                          aria-label={"重置" + label}
                          onClick={() => commit({ ...values, [label]: 0 })}
                        >
                          {value}
                        </Button>
                      </div>
                      <Slider
                        aria-label={label}
                        min={min}
                        max={max}
                        step={1}
                        value={[value]}
                        disabled={frozen || !available}
                        onValueChange={([next]) =>
                          updateLive({ ...values, [label]: next })
                        }
                        onValueCommit={([next]) =>
                          commit({ ...values, [label]: next })
                        }
                      />
                    </div>
                  );
                })}
              </>
            )}
          </aside>
        </section>
        <footer>
          <div>
            <Button
              variant="ghost"
              size="icon"
              aria-label="撤销"
              disabled={frozen || !cursor}
              onClick={() => selectStep(cursor - 1)}
            >
              <Undo2 />
            </Button>
            <Button
              variant="ghost"
              size="icon"
              aria-label="重做"
              disabled={frozen || cursor >= history.length - 1}
              onClick={() => selectStep(cursor + 1)}
            >
              <Redo2 />
            </Button>
            <Button
              variant="ghost"
              size="icon"
              aria-label="按住对比原图"
              aria-pressed={compare}
              disabled={!effective}
              onPointerDown={(e) => {
                e.currentTarget.setPointerCapture(e.pointerId);
                setCompare(true);
              }}
              onLostPointerCapture={() => setCompare(false)}
              onBlur={() => setCompare(false)}
              onKeyDown={(e) => {
                if ([" ", "Enter"].includes(e.key)) setCompare(true);
              }}
              onKeyUp={() => setCompare(false)}
            >
              <Columns2 />
            </Button>
          </div>
          {(needsUpload || section === "服装造型") && (
            <Label className="canvas-character-review">
              <Checkbox
                checked={reviewed}
                disabled={frozen}
                onCheckedChange={(v) => setReviewed(v === true)}
              />
              我有使用权限，且无待授权真人内容。
            </Label>
          )}
          {own && (
            <Button
              variant="ghost"
              disabled={frozen || changes || voicePending}
              onClick={() => setSettings(true)}
            >
              编辑主体
            </Button>
          )}
          <Button
            onClick={save}
            disabled={
              saving ||
              !!status ||
              !changes ||
              voicePending ||
              !frames.length ||
              (!retrySave && needsUpload && !reviewed)
            }
          >
            {operation === "save"
              ? "正在保存…"
              : retrySave
                ? "检查保存状态"
                : own
                  ? "保存"
                  : "保存副本"}
          </Button>
        </footer>
        {error && <FeedbackToast message={error} />}
      </DialogContent>
    </Dialog>
  );
}
async function readReplacement(
  asset: API.AssetSummary,
  projectID: string,
  signal: AbortSignal,
) {
  const media = projectSubjectMedia(asset, projectID);
  const blob = await downloadMediaOriginal(
    { pid: projectID, asset_id: media.asset_id },
    { signal, responseType: "blob" },
  );
  signal.throwIfAborted();
  const url = URL.createObjectURL(blob);
  try {
    return await readCharacterImage(url, signal);
  } finally {
    URL.revokeObjectURL(url);
  }
}
