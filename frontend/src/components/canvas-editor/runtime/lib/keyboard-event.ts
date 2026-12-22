import { isImeComposing } from "@glowloom/canvas/react";
export { isImeComposing };
type KeyboardEventLike = Parameters<typeof isImeComposing>[0];

export function isPlainEnterKey(event: KeyboardEventLike) {
  return (
    event.key === "Enter" &&
    !event.shiftKey &&
    !event.ctrlKey &&
    !event.metaKey &&
    !isImeComposing(event)
  );
}
