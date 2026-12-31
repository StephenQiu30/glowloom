import { useRef } from "react";

// 两个解析窗口都有多个入口，无法绑定单一 DialogTrigger。
export function useAnalysisDialogFocus() {
  const opener = useRef<HTMLButtonElement | null>(null);
  return {
    onOpenAutoFocus() {
      const active = document.activeElement;
      opener.current = active instanceof HTMLButtonElement ? active : null;
    },
    onCloseAutoFocus(event: Event) {
      if (
        !opener.current?.isConnected ||
        document.activeElement !== document.body
      )
        return;
      event.preventDefault();
      opener.current.focus({ preventScroll: true });
    },
  };
}
