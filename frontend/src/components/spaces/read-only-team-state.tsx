import Link from "next/link";
import { ContentState } from "@/components/layout/content-state";
import { Button } from "@/components/ui/button";

const destinations = {
  history: { href: "/assets", label: "浏览团队资产" },
  canvas: { href: "/assets?view=canvas", label: "浏览团队画布" },
  short_drama: { href: "/assets?view=short_drama", label: "浏览团队短剧" },
};

export function ReadOnlyTeamState({
  space,
  view = "history",
}: {
  space: API.SpaceView;
  view?: keyof typeof destinations;
}) {
  const destination = destinations[view];
  return (
    <ContentState
      title={space.name + " · 只读"}
      description={
        space.read_only_reason === "archived"
          ? "团队已归档，所有者恢复后可继续创作。"
          : space.read_only_reason === "governance_blocked"
            ? "团队正在等待所有权接管，暂时只能浏览。"
            : "你可以浏览和播放团队作品。如需创作，请联系团队管理员。"
      }
      actions={
        <Button asChild variant="outline">
          <Link href={destination.href}>{destination.label}</Link>
        </Button>
      }
    />
  );
}
