import { isImeComposing } from "@glowloom/canvas";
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
