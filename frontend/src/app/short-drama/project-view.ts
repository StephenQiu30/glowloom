import { isProjectID } from "@/components/projects/project";

const categories = [
  "character",
  "location",
  "prop",
  "director",
  "text",
  "image",
  "video",
  "audio",
  "script",
  "board",
  "timeline",
] as const;
export function projectView({
  tab,
  board,
  clip,
  view,
  episode,
  canvas,
  node,
  timeline,
  category,
}: Record<string, unknown>) {
  const stage =
    tab === "script" ||
    tab === "create" ||
    tab === "episodes" ||
    tab === "video" ||
    tab === "edit"
      ? tab
      : "assets";
  return {
    initialTab: stage,
    initialCategory: categories.find((value) => category === value) ?? "all",
    initialEpisodeDetail:
      stage === "episodes" &&
      view === "episode" &&
      isProjectID(episode) &&
      !isProjectID(board),
    initialBoardGrid:
      stage === "episodes" && view === "grid" && isProjectID(board),
    initialCanvasView: view === "canvas",
    initialCanvas: isProjectID(canvas) ? canvas : undefined,
    initialEpisode: isProjectID(episode) ? episode : undefined,
    initialBoard: isProjectID(board) ? board : undefined,
    initialClip: isProjectID(board) && isProjectID(clip) ? clip : undefined,
    // The active canvas node and the last open edit can point to different
    // things. A remembered timeline must never focus a node on the canvas.
    initialTimeline:
      stage !== "edit" && isProjectID(timeline) ? timeline : undefined,
    initialNode:
      (stage === "edit" || (stage === "assets" && view !== "list")) &&
      isProjectID(node)
        ? node
        : undefined,
  } as const;
}

// A client-only remount after replaceState can still receive the original server props.
export function mountedProjectView(
  projectID: string,
  location: Pick<Location, "pathname" | "search">,
) {
  if (location.pathname !== "/short-drama/" + projectID) return;
  const query = new URLSearchParams(location.search);
  if (!query.has("tab")) return;
  const single = (key: string) =>
    query.getAll(key).length === 1 ? query.get(key) : undefined;
  return projectView({
    tab: single("tab"),
    category: single("category"),
    view: single("view"),
    canvas: single("canvas"),
    episode: single("episode"),
    board: single("board"),
    clip: single("clip"),
    node: single("node"),
    timeline: single("timeline"),
  });
}
