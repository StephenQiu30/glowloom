type NativeKeyboardEventLike = {
  isComposing?: boolean;
  keyCode?: number;
  which?: number;
};

type KeyboardEventLike = NativeKeyboardEventLike & {
  key?: string;
  shiftKey?: boolean;
  ctrlKey?: boolean;
  metaKey?: boolean;
  nativeEvent?: NativeKeyboardEventLike;
};

export function isImeComposing(event: KeyboardEventLike) {
  const nativeEvent = event.nativeEvent;
  return Boolean(
    event.isComposing ||
    nativeEvent?.isComposing ||
    event.keyCode === 229 ||
    event.which === 229 ||
    nativeEvent?.keyCode === 229 ||
    nativeEvent?.which === 229,
  );
}

const controls =
  "input,textarea,select,button,a,[contenteditable='true'],[role='textbox'],[data-canvas-shortcuts-ignore],[data-canvas-no-zoom]";
const overlays =
  '[role="dialog"],[role="alertdialog"],[role="menu"],[role="listbox"],[data-slot="popover-content"]';

/** The persistent node composer is canvas UI; its nested menus are separate layers. */
export function hasCanvasOverlay(document: Document) {
  return [...document.querySelectorAll(overlays)].some(
    element =>
      !element.classList.contains('canvas-node-composer') &&
      !element.closest('[hidden],[aria-hidden="true"],[data-state="closed"]'),
  );
}

export function isCanvasKeyboardTarget(target: EventTarget | null) {
  return (
    target instanceof Element &&
    !!target.closest('[data-canvas-viewport]') &&
    !target.closest(controls)
  );
}

export function isCanvasShortcut(event: KeyboardEvent) {
  const target = event.target;
  return (
    !event.defaultPrevented &&
    !isImeComposing(event) &&
    !event.repeat &&
    target instanceof Element &&
    (isCanvasKeyboardTarget(target) ||
      (event.code === 'Space' &&
        target.matches(
          '[data-canvas-viewport] button[data-canvas-pan-handle]',
        ) &&
        !target.closest(
          '[data-canvas-shortcuts-ignore],[data-canvas-no-zoom]',
        ))) &&
    !hasCanvasOverlay(target.ownerDocument)
  );
}
