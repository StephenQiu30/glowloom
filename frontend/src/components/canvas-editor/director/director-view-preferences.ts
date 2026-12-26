import {
  defaultDirectorPreview,
  directorPreviewPercent,
  type DirectorPreview,
} from "./director-view-layout";

// Display-only preferences. No scene, asset, identity, draft or save state is stored here.
const PREVIEW_KEY = "glowloom.director.preview.v1";

export function loadDirectorPreview(): DirectorPreview {
  try {
    const {
      previewPosition: { x, y },
      previewPercent,
      visible,
    } = JSON.parse(window.localStorage.getItem(PREVIEW_KEY) ?? "null");
    if (
      [x, y].every((n) => Number.isFinite(n) && n >= 0 && n <= 1) &&
      Number.isFinite(previewPercent) &&
      previewPercent >= directorPreviewPercent.min &&
      previewPercent <= directorPreviewPercent.max &&
      typeof visible === "boolean"
    ) {
      return { previewPosition: { x, y }, previewPercent, visible };
    }
  } catch {
    // Blocked or invalid preferences must not prevent the editor from opening.
  }
  return defaultDirectorPreview;
}

export function storeDirectorPreview({
  previewPosition: { x, y },
  previewPercent,
  visible,
}: DirectorPreview) {
  try {
    window.localStorage.setItem(
      PREVIEW_KEY,
      JSON.stringify({ previewPosition: { x, y }, previewPercent, visible }),
    );
  } catch {
    // Editing and capture are independent of the optional window preference.
  }
}

const HELP_KEY = "glowloom.director.help.v1";
export function directorHelpSeen() {
  try {
    return window.localStorage.getItem(HELP_KEY) === "seen";
  } catch {
    return false;
  }
}
export function markDirectorHelpSeen() {
  try {
    window.localStorage.setItem(HELP_KEY, "seen");
  } catch {
    /* Optional view preference. */
  }
}
