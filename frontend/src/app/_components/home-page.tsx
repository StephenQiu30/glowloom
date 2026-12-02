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

export function HomePage({
  initialType = "image",
}: {
  initialType?: CreationType;
}) {
  return (
    <PageLayout screen="home" fullBleed>
      <div className="home-page">
        <TopAtmosphere className="home-atmosphere motion-breathe" />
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
            <Card data-variant="feature" className="home-feature">
              <CardContent>
                <ReferenceCover image="amber-perfume" />
              </CardContent>
              <CardHeader>
                <CardTitle>探索创作灵感</CardTitle>
              </CardHeader>
              <Link
                href="/explore"
                className="home-feature-link"
                aria-label="探索创作灵感"
              >
                <ArrowUpRight aria-hidden="true" />
              </Link>
            </Card>
            <ul className="home-destination-links">
              {destinations.map(({ id, label, description, href, cover }) => (
                <li key={href} className="min-w-0">
                  <Button
                    variant="ghost"
                    asChild
                    className="home-destination-link"
                  >
                    <Link
                      href={href}
                      aria-label={label}
                      aria-describedby={`home-destination-${id}`}
                    >
                      <span className="home-destination-cover">
                        <Image
                          src={cover}
                          alt=""
                          fill
                          unoptimized
                          className="object-cover"
                        />
                      </span>
                      <span className="home-destination-copy">
                        <span className="home-destination-title">{label}</span>
                        <span
                          className="home-destination-description"
                          id={`home-destination-${id}`}
                        >
                          {description}
                        </span>
                      </span>
                    </Link>
                  </Button>
                </li>
              ))}
            </ul>
          </div>
        </section>
        <InspirationGallery />
      </div>
    </PageLayout>
  );
}
