import {
  AudioLines,
  Box,
  Clapperboard,
  Film,
  ImageIcon,
  Layers,
  Layers2,
  Scan,
  SquarePlay,
  SquareUserRound,
  StickyNote,
  Type,
  type LucideIcon,
} from "lucide-react";

const icons: Record<string, LucideIcon> = {
  文本: Type,
  分镜: Clapperboard,
  图片: ImageIcon,
  视频: SquarePlay,
  音频: AudioLines,
  主体: SquareUserRound,
  便签: StickyNote,
  时间线: Film,
  导演台: Box,
  "3D 模型": Box,
  导演工具箱: Clapperboard,
  图层编辑: Layers,
  堆叠: Layers2,
};

export function CanvasMentionIcon({ kind }: { kind?: string }) {
  const Icon = icons[kind ?? ""] ?? Scan;
  return <Icon aria-hidden className="size-4 shrink-0" />;
}
