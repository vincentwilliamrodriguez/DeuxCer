import { useEffect, useRef, type RefObject } from "react";

const FOCUSABLE_SELECTOR = [
  'a[href]:not([tabindex="-1"])',
  'button:not([disabled]):not([tabindex="-1"])',
  'input:not([disabled]):not([type="hidden"]):not([tabindex="-1"])',
  'select:not([disabled]):not([tabindex="-1"])',
  'textarea:not([disabled]):not([tabindex="-1"])',
  '[tabindex]:not([tabindex="-1"])',
].join(", ");

function getFocusableElements(container: HTMLElement): HTMLElement[] {
  const nodes = Array.from(
    container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
  );
  return nodes.filter((el) => {
    if (el.getAttribute("aria-hidden") === "true") return false;
    const style = window.getComputedStyle(el);
    if (style.display === "none" || style.visibility === "hidden") return false;
    return el.getClientRects().length > 0;
  });
}

export interface UseModalFocusTrapOptions {
  /** Called when Escape is pressed while this dialog is active (top layer). */
  onEscape?: () => void;
  /** Set to false when another modal/drawer is stacked above this one. */
  enabled?: boolean;
  /** Optional ref to focus on initial open (false -> true transition only). */
  initialFocusRef?: RefObject<HTMLElement | null>;
}

/**
 * Accessible focus trap & Escape handler shared across all DeuxCer dialogs/drawers:
 * - Captures previously focused element on closed->open transition and restores it on close.
 * - Moves initial focus inside the container ONLY when opening (never on prop/date updates).
 * - Cycles Tab / Shift+Tab within focusable descendants while `enabled` is true.
 * - Calls `onEscape` on Escape key only when `enabled` is true (top layer).
 */
export function useModalFocusTrap(
  open: boolean,
  containerRef: RefObject<HTMLElement | null>,
  options: UseModalFocusTrapOptions = {},
): void {
  const { onEscape, enabled = true, initialFocusRef } = options;
  const wasOpenRef = useRef(false);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const onEscapeRef = useRef(onEscape);
  onEscapeRef.current = onEscape;

  // Initial focus capture & restoration on open/close transitions only
  useEffect(() => {
    if (open && !wasOpenRef.current) {
      wasOpenRef.current = true;
      const active = document.activeElement;
      previousFocusRef.current =
        active instanceof HTMLElement ? active : null;

      const raf = window.requestAnimationFrame(() => {
        const container = containerRef.current;
        if (!container) return;
        const target = initialFocusRef?.current;
        if (target && container.contains(target) && !target.hasAttribute("disabled")) {
          target.focus({ preventScroll: true });
          return;
        }
        const focusables = getFocusableElements(container);
        if (focusables.length > 0) {
          focusables[0].focus({ preventScroll: true });
        } else {
          if (!container.hasAttribute("tabindex")) {
            container.setAttribute("tabindex", "-1");
          }
          container.focus({ preventScroll: true });
        }
      });

      return () => window.cancelAnimationFrame(raf);
    }

    if (!open && wasOpenRef.current) {
      wasOpenRef.current = false;
      const prev = previousFocusRef.current;
      previousFocusRef.current = null;
      if (prev && document.body.contains(prev)) {
        window.requestAnimationFrame(() => {
          prev.focus({ preventScroll: true });
        });
      }
    }
    return undefined;
  }, [open, containerRef, initialFocusRef]);

  // Ensure focus is restored if dialog unmounts while open
  useEffect(() => {
    return () => {
      if (wasOpenRef.current && previousFocusRef.current) {
        const prev = previousFocusRef.current;
        previousFocusRef.current = null;
        if (document.body.contains(prev)) {
          prev.focus({ preventScroll: true });
        }
      }
    };
  }, []);

  // Tab trap & Escape handling when top-most layer
  useEffect(() => {
    if (!open || !enabled) return;

    const handleKeyDown = (event: KeyboardEvent) => {
      const container = containerRef.current;
      if (!container) return;

      if (event.key === "Escape") {
        if (onEscapeRef.current) {
          event.preventDefault();
          event.stopPropagation();
          onEscapeRef.current();
        }
        return;
      }

      if (event.key !== "Tab") return;

      const focusables = getFocusableElements(container);
      if (focusables.length === 0) {
        event.preventDefault();
        container.focus({ preventScroll: true });
        return;
      }

      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const active = document.activeElement as HTMLElement | null;

      if (event.shiftKey) {
        if (!active || !container.contains(active) || active === first) {
          event.preventDefault();
          last.focus();
        }
      } else {
        if (!active || !container.contains(active) || active === last) {
          event.preventDefault();
          first.focus();
        }
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [open, enabled, containerRef]);
}
