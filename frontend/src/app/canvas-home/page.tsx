import { PageLayout } from "@/components/layout/page-layout";
import { TopAtmosphere } from "@/components/layout/top-atmosphere";
import { CanvasCollections } from "./_components/canvas-collections";
import { CanvasEntry } from "./_components/canvas-entry";
import { CanvasEntryLight } from "./_components/canvas-entry-light";
import styles from "./canvas-home.module.css";

export const metadata = { title: "画布 · 织光" };

export default function Page() {
  return (
    <PageLayout screen="canvas-home" fullBleed>
      <div className={styles.page}>
        <TopAtmosphere />
        <section className={styles.hero} aria-labelledby="canvas-home-title">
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
