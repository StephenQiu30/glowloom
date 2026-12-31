import { Typeset } from "@/components/ui/typeset";
import { StaggerSection } from "@/components/motion";
import SpotlightCard from "@/components/ui/react-bits/SpotlightCard";
import Image from "next/image";
import Link from "next/link";
import { ArrowRight, ArrowUpRight } from "lucide-react";
import { studioNavigation } from "@/components/layout/studio-navigation";
import { PageLayout } from "@/components/layout/page-layout";
import { TopAtmosphere } from "@/components/layout/top-atmosphere";
import { InspirationGallery } from "@/components/inspiration/gallery";
import { ReferenceCover } from "@/components/inspiration/reference-cover";
import type { CreationType } from "@/components/generation/creation-types";
import { Button } from "@/components/ui/button";

import { HomeCreation } from "./home-creation";

const destinations = [
  {
    ...studioNavigation.shortDrama,
    description: "管理剧本与视频",
    cover: "/cinema/14cb8f8a1b3390b2.jpg",
  },
  {
    id: "canvas",
    label: "我的画布",
    description: "串联想法与素材",
    href: "/assets?view=canvas",
    cover: "/design/reference/covers/moonlight-whale.webp",
  },
  {
    ...studioNavigation.motion,
    description: "探索画面的运动与风格",
    cover: "/design/butterfly-a86a055c.jpeg",
  },
  {
    ...studioNavigation.marketing,
    description: "创作商品与品牌内容",
    cover: "/design/reference/covers/citrus-still-life.webp",
  },
];

function HomeDestinationCard({
  id,
  label,
  description,
  href,
  cover,
}: (typeof destinations)[number]) {
  return (
    <Button variant="ghost" asChild className="home-destination-link">
      <Link
        href={href}
        aria-label={label}
        aria-describedby={`home-destination-${id}`}
      >
        <span className="home-destination-cover bg-muted">
          <Image src={cover} alt="" fill unoptimized className="object-cover" />
        </span>
        <span className="home-destination-copy">
          <Typeset as="span" variant="label" className="leading-snug">
            {label}
          </Typeset>
          <Typeset
            as="span"
            variant="caption"
            id={`home-destination-${id}`}
            className="leading-snug"
          >
            {description}
          </Typeset>
        </span>
      </Link>
    </Button>
  );
}

export function HomePage({
  initialType = "image",
}: {
  initialType?: CreationType;
}) {
  return (
    <PageLayout screen="home">
      <div className="home-page">
        <HomeCreation initialType={initialType} />
        <section
          aria-labelledby="home-destinations"
          className="home-destinations"
        >
          <div className="workspace-section-heading">
            <Typeset as="h2" variant="section" id="home-destinations">
              创作工作台
            </Typeset>
            <Button variant="ghost" asChild>
              <Link href="/ai-tools">
                所有工具{" "}
                <ArrowRight aria-hidden="true" data-icon="inline-end" />
              </Link>
            </Button>
          </div>
          <StaggerSection
            trigger="mount"
            distance={22}
            duration={0.58}
            initialOpacity={0.3}
            stagger={0.09}
            className="home-destination-grid"
          >
            <SpotlightCard className="home-feature rounded-2xl p-0 [--spotlight-card-surface:var(--muted)]">
              <Link
                href="/explore"
                className="relative block h-full w-full rounded-[inherit] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
              >
                <ReferenceCover image="amber-perfume" />
                <span className="absolute inset-x-0 bottom-0 flex items-center justify-between bg-linear-to-t from-black/80 to-transparent px-5 pt-12 pb-4 text-lg font-medium text-white">
                  探索创作灵感
                  <ArrowUpRight aria-hidden="true" className="size-5" />
                </span>
              </Link>
            </SpotlightCard>
            <ul className="home-destination-links">
              {destinations.map((destination) => (
                <li key={destination.href} className="min-w-0">
                  <SpotlightCard className="h-full rounded-2xl p-0 [--spotlight-card-surface:var(--surface-1)]">
                    <HomeDestinationCard {...destination} />
                  </SpotlightCard>
                </li>
              ))}
            </ul>
          </StaggerSection>
        </section>
        <InspirationGallery />
      </div>
      <TopAtmosphere scrollFade />
    </PageLayout>
  );
}
