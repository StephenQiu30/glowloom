import { PageLayout } from "@/components/layout/page-layout";
import { TopAtmosphere } from "@/components/layout/top-atmosphere";
import { ShortDramaStudio } from "./studio";
import styles from "./studio-surface.module.css";

export const metadata = { title: "短剧工作室 · 织光" };

export default function Page() {
  return (
    <PageLayout screen="short-drama">
      <TopAtmosphere className={styles.atmosphere} scrollFade />
      <div className={styles.studio}>
        <ShortDramaStudio />
      </div>
    </PageLayout>
  );
}
