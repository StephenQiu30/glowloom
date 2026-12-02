import { subscribeContextChange } from "@/lib/request";
import type { PersonalReferenceCopy } from "@/components/media/copy-personal-references";
import type { StudioInput } from "./studio-input";

// Files, unsubmitted text and transfer keys belong to the active browser page.
// A completed upload, prompt draft or Agent session is recovered from its owner API.
type Handoff = {
  owner: string;
  project: string;
  input: StudioInput;
  copy?: PersonalReferenceCopy;
};
let pending: Handoff | undefined;
subscribeContextChange(() => {
  pending = undefined;
});
function handoff(owner: string, project: string) {
  return pending?.owner === owner && pending.project === project
    ? pending
    : undefined;
}
export function persistStudioInput(
  owner: string,
  project: string,
  input: StudioInput,
) {
  pending = { owner, project, input };
}
export function restoreStudioInput(owner: string, project: string) {
  return handoff(owner, project)?.input;
}
export function freezeStudioCopy(
  owner: string,
  project: string,
  copy: PersonalReferenceCopy,
) {
  const row = handoff(owner, project);
  if (!row) throw new Error("账号、空间或项目已变化，请重新选择参考。");
  row.copy ??= copy;
  return row.copy;
}
export type RedrawProgress = { uploadedID?: string; draftID?: string };
export function rememberRedraw(
  owner: string,
  project: string,
  progress: RedrawProgress,
) {
  const row = handoff(owner, project);
  if (row?.input.kind === "redraw") {
    row.input = {
      ...row.input,
      ...progress,
      ...(progress.uploadedID ? { file: undefined } : {}),
    };
  }
}
export function consumeStudioInput(owner: string, project: string) {
  if (handoff(owner, project)) pending = undefined;
}
