import { uploadMediaAsset } from "@/api/media";
import { getSubjectMedia } from "@/api/subjects";
import { validateUpload } from "@/components/media/library";
import {
  readProjectMediaPreview,
  requireLiveProjectMediaPreview,
  type ProjectPreviewGrant,
} from "@/components/media/project-preview";
import type {
  SubjectMedia,
  UnifiedSubject,
} from "@/components/subjects/unified-contracts";
import { projectSubjectMedia } from "./subject-node-state";
import {
  characterViews,
  characterViewNames,
  templateImage,
  type CharacterTemplate,
} from "./character-templates";

export type CharacterUpload = {
  file: File;
  key: string;
  asset?: API.AssetSummary;
};
export const pendingCharacterFile = (file: File): CharacterUpload => ({
  file,
  key: crypto.randomUUID(),
});

export async function readCharacterImage(src: string, signal: AbortSignal) {
  const image = new Image();
  image.src = src;
  const stop = () => {
    image.removeAttribute("src");
  };
  signal.addEventListener("abort", stop, { once: true });
  try {
    await image.decode();
    signal.throwIfAborted();
    return image;
  } finally {
    signal.removeEventListener("abort", stop);
  }
}

export async function readBoundImage(
  subject: UnifiedSubject,
  media: SubjectMedia,
  signal: AbortSignal,
) {
  const data = await getSubjectMedia(
    { id: subject.id, version: subject.version_id, binding: media.binding_id },
    { responseType: "blob", signal },
  );
  signal.throwIfAborted();
  if (!(data instanceof Blob) || !data.size || !data.type.startsWith("image/"))
    throw new Error("无法载入角色图片");
  const url = URL.createObjectURL(data);
  try {
    return await readCharacterImage(url, signal);
  } finally {
    URL.revokeObjectURL(url);
  }
}

export async function characterFile(canvas: HTMLCanvasElement, name: string) {
  const blob = await new Promise<Blob>((resolve, reject) =>
    canvas.toBlob(
      (data) => {
        if (data?.size) resolve(data);
        else reject(new Error("图片导出失败"));
      },
      "image/webp",
      0.96,
    ),
  );
  const file = new File(
    [blob],
    name + (blob.type === "image/webp" ? ".webp" : ".png"),
    { type: blob.type },
  );
  const failure = validateUpload(file);
  if (failure) throw new Error(failure);
  return pendingCharacterFile(file);
}

export async function templateFiles(
  template: CharacterTemplate,
  signal: AbortSignal,
) {
  return Promise.all(
    characterViews.map(async (view) => {
      const image = await readCharacterImage(
        templateImage(template, view),
        signal,
      );
      const canvas = document.createElement("canvas");
      canvas.width = image.naturalWidth;
      canvas.height = image.naturalHeight;
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("无法读取模板图片");
      ctx.drawImage(image, 0, 0);
      return characterFile(
        canvas,
        template.name + "_" + characterViewNames[view],
      );
    }),
  );
}

export async function importCharacterFiles(
  projectID: string,
  files: CharacterUpload[],
  reviewed: boolean,
  signal: AbortSignal,
  checkOwner: () => void,
) {
  if (!files.length || !reviewed) throw new Error("请先确认素材使用权限");
  const values: ProjectPreviewGrant[] = [];
  for (const item of files) {
    signal.throwIfAborted();
    checkOwner();
    if (!item.asset) {
      const { asset } = await uploadMediaAsset(
        { pid: projectID },
        { local_review_confirmed: true },
        item.file,
        { signal, headers: { "Idempotency-Key": item.key } },
      );
      signal.throwIfAborted();
      checkOwner();
      if (!asset || projectSubjectMedia(asset, projectID).kind !== "image")
        throw new Error("角色图片上传回执不匹配");
      item.asset = asset;
    }
    const media = projectSubjectMedia(item.asset, projectID);
    const preview = await readProjectMediaPreview(
      projectID,
      media.asset_id,
      signal,
      { expected: { kind: "image", revision: media.asset_revision } },
    );
    signal.throwIfAborted();
    checkOwner();
    values.push(preview);
  }
  values.forEach(requireLiveProjectMediaPreview);
  return values;
}
