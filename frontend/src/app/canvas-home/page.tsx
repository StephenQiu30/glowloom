import { PageLayout } from "@/components/layout/page-layout";
import { TopAtmosphere } from "@/components/layout/top-atmosphere";
import { CanvasCollections } from "./_components/canvas-collections";
import { CanvasEntry } from "./_components/canvas-entry";
import { CanvasEntryLight } from "./_components/canvas-entry-light";

export const metadata = { title: "画布 · 织光" };

export default function Page() {
  return (
    <PageLayout screen="canvas-home">
      <div className="relative isolate min-h-full min-w-0">
        <TopAtmosphere />
        <section
          className="mb-[clamp(var(--ui-control-size-large),4.5cqi,calc(var(--spacing)*14))] [&_h1]:mb-7 [&_h1]:text-center [&_h1]:text-(length:--home-title-size) [&_h1]:leading-(--ui-leading-display) [&_h1]:font-semibold [&_h1]:text-balance [&_h1]:text-foreground max-md:[&_h1]:mb-(--layout-gap)"
          aria-labelledby="canvas-home-title"
        >
          <h1 id="canvas-home-title">
            用<span className="top-atmosphere-keyword">画布</span>，开始创作
          </h1>
          <CanvasEntry decoration={<CanvasEntryLight />} />
        </section>
        <CanvasCollections />
      </div>
    </PageLayout>
  );
}
