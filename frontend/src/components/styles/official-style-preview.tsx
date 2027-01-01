import Image from "next/image";
import { cinemaPreviewAsset } from "@/components/canvas-editor/cinema-kit/cinema-preview";
import type { StyleSummary } from "./style-api";

// Decorative examples only. Never bind these thumbnails as generation inputs.
const examples: Record<string, [string, string]> = {
  好莱坞电影风格: ["palette", "复古好莱坞色调"],
  霓虹赛博电影风格: ["palette", "港片霓虹色调"],
  冷色调电影风格: ["palette", "暗黑冷色调"],
  复古科幻原子朋克: ["style", "复古对称美学"],
  欧美超现实游戏CG渲染风: ["palette", "幻彩史诗色调"],
  国漫3D高清渲染风: ["style", "3D动画风"],
  日系平涂动漫风: ["style", "治愈日漫风"],
  美式游戏概念艺术动画: ["style", "美式迷幻青春"],
};
export function OfficialStylePreview({
  style,
  fallback,
}: {
  style?: StyleSummary | null;
  fallback: React.ReactNode;
}) {
  const key = style && !style.owned ? examples[style.name] : null;
  const asset = Array.isArray(key) && cinemaPreviewAsset(...key);
  return asset ? (
    <Image src={asset.image} unoptimized fill className="object-cover" alt="" />
  ) : (
    fallback
  );
}
