import Image from "next/image";
import Link from "next/link";
import { useEffect, useState } from "react";
import { ArrowUpRight, Pause, Play } from "lucide-react";
import { OverflowNavigation } from "@/components/layout/overflow-navigation";
import { Button } from "@/components/ui/button";
import styles from "./marketing.module.css";

const slides = [
  "/design/reference/covers/cobalt-headphones.webp",
  "/design/reference/studios/marketing-left.png",
  "/design/reference/studios/marketing-center.png",
  "/design/reference/covers/amber-perfume.webp",
  "/design/reference/studios/marketing-right.png",
];

export function MarketingShowcase() {
  const [active, setActive] = useState(2);
  const [paused, setPaused] = useState(false);
  const [hovered, setHovered] = useState(false);
  useEffect(() => {
    const motion = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    if (!motion) return;
    const syncMotion = () => setPaused(motion.matches);
    syncMotion();
    motion.addEventListener("change", syncMotion);
    return () => motion.removeEventListener("change", syncMotion);
  }, []);
  useEffect(() => {
    if (paused || hovered) return;
    const timer = window.setInterval(
      () => setActive((index) => (index + 1) % slides.length),
      5000,
    );
    return () => window.clearInterval(timer);
  }, [paused, hovered]);
  return (
    <section
      aria-label="营销案例"
      className={styles.showcase}
      onPointerEnter={(event) => setHovered(event.pointerType === "mouse")}
      onPointerLeave={() => setHovered(false)}
      onFocus={(event) => {
        if (
          event.target.matches(":focus-visible") &&
          event.target.hasAttribute("data-position")
        )
          setPaused(true);
      }}
    >
      {slides.map((src, index) => {
        const position = (index - active + slides.length + 2) % slides.length;
        return (
          <Button
            key={src}
            variant="ghost"
            type="button"
            className={styles.slide}
            data-position={position}
            aria-label={`营销案例 ${index + 1}`}
            aria-pressed={position === 2}
            onClick={() => {
              setActive(index);
              setPaused(true);
            }}
          >
            <Image src={src} alt="" fill unoptimized className="object-cover" />
          </Button>
        );
      })}
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        className={styles.play}
        aria-label={paused ? "播放轮播" : "暂停轮播"}
        onClick={() => setPaused(!paused)}
      >
        {paused ? <Play /> : <Pause />}
      </Button>
    </section>
  );
}

const tools = [
  ["视频复刻", "video-remake", "参考原片重现镜头"],
  ["商品替换", "image-inpaint", "替换画面中的商品"],
  ["商品摄影", "image-relight", "调整商品光影"],
  ["商品广告", "image-generation", "展示产品卖点"],
  ["图片多尺寸", "image-outpaint", "适配不同版位"],
  ["视频改画幅", "video-partial-reshoot", "调整视频构图"],
  ["图片翻译", "smart-edit", "转换图片文字"],
  ["广告海报复刻", "layer-separation", "沿用海报版式"],
  ["妆造焕新", "digital-human", "尝试不同造型"],
  ["图片复刻", "image-edit", "参考原图创作"],
];

export function MarketingTools({
  onSelect,
}: {
  onSelect: (title: string) => void;
}) {
  return (
    <div className={styles.tools}>
      <Button asChild variant="secondary" className={styles.assets}>
        <Link href="/assets?view=marketing">
          查看资产 <ArrowUpRight />
          <span aria-hidden="true">
            {slides.slice(1, 4).map((src) => (
              <Image
                key={src}
                src={src}
                alt=""
                width={64}
                height={64}
                unoptimized
              />
            ))}
          </span>
        </Link>
      </Button>
      <OverflowNavigation label="营销工具" overlay>
        <div className="flex gap-2">
          {tools.map(([title, image, summary]) => (
            <Button
              key={title}
              type="button"
              aria-label={title}
              variant="ghost"
              className={styles.tool}
              onClick={() => onSelect(title)}
            >
              <Image
                fill
                unoptimized
                src={`/design/tools/${image}.webp`}
                alt=""
                className="object-cover"
              />
              <span className="relative text-sm font-medium">{title}</span>
              <span className="relative text-xs text-white/80">{summary}</span>
            </Button>
          ))}
        </div>
      </OverflowNavigation>
    </div>
  );
}
