import styles from "./composer-light.module.css";

/** Decorative light sits behind the editable surface and never receives input. */
export function ComposerLight({ quiet }: { quiet: boolean }) {
  return (
    <span aria-hidden="true" className={styles.light} data-quiet={quiet} />
  );
}
