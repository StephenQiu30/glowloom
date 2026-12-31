import { Typeset } from "@/components/ui/typeset";
import { ArrowUpRight } from "lucide-react";
import { cn } from "cn";
import SpotlightCard from "@/components/ui/react-bits/SpotlightCard";
import { BrandMark } from "@/components/brand/brand";
import styles from "./product-footer.module.css";
import Link from "next/link";
import { Copyright, LegalLinks } from "./legal-links";

const profile = "https://github.com/StephenQiu30";

const projects = [
  ["Framefetch", "framefetch"],
  ["Ripplesight", "ripplesight"],
  ["CVory", "cvory"],
] as const;

const column =
  "flex flex-col items-start text-sm [&_a]:inline-flex [&_a]:min-h-11 [&_a]:items-center [&_a]:gap-1 [&_a]:text-muted-foreground [&_a]:transition-colors [&_a:hover]:text-foreground md:[&_a]:min-h-9 [&_h2]:mb-2 [&_h2]:font-medium";

export function ProductFooter() {
  return (
    <footer className="product-footer shrink-0 border-t bg-muted/30 px-(--layout-content-x)">
      <div className="mx-auto max-w-7xl pt-10 sm:pt-14">
        <div className="grid grid-cols-2 gap-x-4 gap-y-8 md:grid-cols-[2fr_1fr_1fr_1fr]">
          <div className="col-span-full md:col-span-1">
            <Link
              href="/"
              className="inline-flex items-center gap-2 text-lg font-semibold tracking-tight"
            >
              <BrandMark /> 织光 Glowloom
            </Link>
            <Typeset variant="muted" className="mt-3 leading-6">
              从灵感到分镜，
              <br className="hidden md:block" />用 AI 创作图片与视频。
            </Typeset>
          </div>
          <nav aria-label="创作工具" className={column}>
            <Typeset as="h2">创作工具</Typeset>
            <Link href="/explore">探索</Link>
            <Link href="/ai-tools">AI 工具</Link>
            <Link href="/short-drama">短剧工作室</Link>
          </nav>
          <nav aria-label="服务与政策" className={column}>
            <Typeset as="h2">服务与政策</Typeset>
            <LegalLinks />
          </nav>
          <nav
            aria-label="友情链接"
            className={cn(column, "col-span-full md:col-span-1")}
          >
            <Typeset as="h2">友情链接</Typeset>
            <div className="flex w-full flex-wrap justify-between gap-x-3 md:flex-col">
              {projects.map(([name, slug]) => (
                <a
                  key={slug}
                  href={profile + "/" + slug}
                  className="group w-fit"
                >
                  {name}
                  <ArrowUpRight
                    aria-hidden
                    className="size-3.5 opacity-50 group-hover:opacity-100"
                  />
                </a>
              ))}
            </div>
          </nav>
        </div>
        <div className="mt-6 flex flex-wrap items-center justify-between gap-x-3 border-t py-4 text-xs text-muted-foreground">
          <span>
            <Copyright />
          </span>
          <a
            className="inline-flex min-h-11 flex-wrap items-center gap-x-2 hover:text-foreground"
            href={profile}
          >
            <Typeset as="span" className="font-medium text-foreground">
              Stephen Qiu
            </Typeset>{" "}
            @StephenQiu30
          </a>
        </div>
        <div aria-hidden="true" className={styles.wordmark}>
          <svg width="0" height="0" className="absolute">
            <defs>
              <clipPath id="glowloom-letters" clipPathUnits="objectBoundingBox">
                <text
                  transform="scale(0.001 0.00909091)"
                  x="-8"
                  y="121"
                  textLength="1000"
                  lengthAdjust="spacingAndGlyphs"
                  fontSize="160"
                  fontWeight="800"
                  letterSpacing="-5"
                >
                  Glowloom
                </text>
              </clipPath>
            </defs>
          </svg>
          <div className={styles.light}>
            <SpotlightCard
              spotlightColor="var(--foreground)"
              intensity={0.48}
              spotlightSize={215}
              smoothing={0.38}
              softness={0.92}
              borderGlow={0}
              proximity={48}
              flare={false}
              className="absolute! inset-0 rounded-none! bg-transparent! p-0! shadow-none!"
            />
          </div>
        </div>
      </div>
    </footer>
  );
}
