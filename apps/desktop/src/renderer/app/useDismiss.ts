import { useEffect } from "react";

// The most recently opened layer owns Escape. Native dialogs handle their own cancel event.
const stack: Array<() => void> = [];
export function useDismiss(open: boolean, close: () => void) {
  useEffect(() => {
    if (!open) return;
    const returnTo = document.activeElement;
    const dismiss = () => {
      close();
      if (returnTo instanceof HTMLElement && returnTo.isConnected) returnTo.focus();
    };
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.isComposing || e.defaultPrevented ||
          document.querySelector("dialog[open]") || stack.at(-1) !== dismiss) return;
      e.preventDefault();
      dismiss();
    };
    stack.push(dismiss);
    document.addEventListener("keydown", key);
    return () => {
      stack.splice(stack.indexOf(dismiss), 1);
      document.removeEventListener("keydown", key);
    };
  }, [open]);
}
