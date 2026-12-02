import styles from "./canvas-entry-light.module.css";

/** Decorative layers stay independent of the button's icon, text and focus ring. */
export function CanvasEntryLight() {
  return (
    <span aria-hidden="true" className={styles.light}>
      <span className={`${styles.wash} motion-breathe`} />
      <span className={styles.arcs} />
    </span>
  );
}
