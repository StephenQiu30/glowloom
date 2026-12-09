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
import { CardContent, CardHeader, CardTitle, Card } from "@/components/ui/card";

import { HomeCreation } from "./home-creation";
import "./home-page.css";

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
          <span className="text-sm leading-snug font-medium">{label}</span>
          <span
            id={`home-destination-${id}`}
            className="text-xs leading-snug text-muted-foreground"
          >
            {description}
          </span>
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
            <h2 id="home-destinations">创作工作台</h2>
            <Button variant="ghost" asChild>
              <Link href="/ai-tools">
                所有工具{" "}
                <ArrowRight aria-hidden="true" data-icon="inline-end" />
              </Link>
            </Button>
          </div>
          <div className="home-destination-grid">
            <Link
              href="/explore"
              className="group/explore rounded-2xl focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
            >
              <Card className="home-feature h-full gap-0 rounded-2xl bg-(--surface-1) py-0 transition-colors group-hover/explore:bg-(--surface-2)">
                <CardContent className="relative min-h-0 flex-1 bg-muted px-0">
                  <ReferenceCover image="amber-perfume" loading="lazy" />
                </CardContent>
                <CardHeader className="flex items-center justify-between gap-3 border-t border-border/50 px-4 py-3">
                  <CardTitle className="text-sm">探索创作灵感</CardTitle>
                  <ArrowUpRight
                    aria-hidden="true"
                    className="size-4 shrink-0"
                  />
                </CardHeader>
              </Card>
            </Link>
            <ul className="home-destination-links">
              {destinations.map((destination) => (
                <li key={destination.href} className="min-w-0">
                  <HomeDestinationCard {...destination} />
                </li>
              ))}
            </ul>
          </div>
        </section>
        <InspirationGallery />
      </div>
      <TopAtmosphere scrollFade />
    </PageLayout>
  );
}
