import { notFound } from "next/navigation";
import { isProjectID } from "@/components/projects/project";
import { DramaProject } from "../drama-project";

export default async function Page({
  params,
  searchParams,
}: {
  params: Promise<{ projectID: string }>;
  searchParams: Promise<{
    view?: string;
    brief?: string;
    product?: string | string[];
    node?: string;
    episode?: string;
    version?: string;
    lineage?: string;
    source?: string;
    start?: string;
    end?: string;
    tab?: string | string[];
    session?: string | string[];
    video_asset?: string | string[];
    video_draft?: string | string[];
  }>;
}) {
  const [
    { projectID },
    {
      view,
      brief,
      tab,
      node,
      episode,
      session,
      version,
      lineage,
      source,
      start,
      end,
      product,
      video_asset,
      video_draft,
    },
  ] = await Promise.all([params, searchParams]);
  if ((brief !== undefined && !isProjectID(brief)) || !isProjectID(projectID))
    notFound();
  if (
    (product !== undefined && !isProjectID(product)) ||
    (video_asset !== undefined && !isProjectID(video_asset)) ||
    (video_draft !== undefined && !isProjectID(video_draft))
  )
    notFound();
  const initialVideo =
    tab === "video" && (video_asset || video_draft)
      ? { uploadedID: video_asset, draftID: video_draft }
      : undefined;
  const hasSource = [version, lineage, source, start, end].some(
    (v) => v !== undefined,
  );
  const pin =
    isProjectID(version) &&
    isProjectID(lineage) &&
    isProjectID(source) &&
    typeof start === "string" &&
    /^\d{1,9}$/.test(start) &&
    typeof end === "string" &&
    /^\d{1,9}$/.test(end) &&
    +end > +start &&
    +end - +start <= 8000
      ? {
          version_id: version,
          lineage_id: lineage,
          source_id: source,
          start: +start,
          end: +end,
        }
      : undefined;
  if (hasSource && !pin) notFound();
  return (
    <DramaProject
      projectID={projectID}
      initialCanvasView={view === "canvas"}
      initialBrief={brief}
      initialProduct={isProjectID(product) ? product : undefined}
      initialEpisode={isProjectID(episode) ? episode : undefined}
      initialExcerpt={pin}
      initialVideo={initialVideo}
      initialNode={view !== "list" && isProjectID(node) ? node : undefined}
      initialTab={
        tab === "create"
          ? "create"
          : tab === "episodes"
            ? "episodes"
            : tab === "script"
              ? "script"
              : tab === "video" || tab === "edit"
                ? tab
                : "assets"
      }
      initialSession={isProjectID(session) ? session : undefined}
    />
  );
}
