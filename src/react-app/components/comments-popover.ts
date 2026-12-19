import { useLayoutEffect, useState } from "react";
import type { CSSProperties, RefObject } from "react";
import {
  computePopoverPosition,
  type Point,
  type PopoverPosition,
} from "../comments-ui";

export interface PopoverFallbackSize {
  width: number;
  height: number;
}

/**
 * Measure a popover and keep its computed placement beside the pin updated as
 * the pin moves, the content resizes, or the window resizes. On compact
 * viewports CSS turns the popover into a bottom sheet and ignores these vars.
 */
export const usePopoverPosition = (
  ref: RefObject<HTMLElement | null>,
  anchor: Point,
  fallback: PopoverFallbackSize
): PopoverPosition => {
  const [size, setSize] = useState<PopoverFallbackSize | null>(null);
  const [viewport, setViewport] = useState(() => ({
    width: typeof window !== "undefined" ? window.innerWidth : 1024,
    height: typeof window !== "undefined" ? window.innerHeight : 768,
  }));

  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) {
      return;
    }
    const measure = () => {
      const rect = element.getBoundingClientRect();
      setSize((previous) =>
        previous &&
        previous.width === rect.width &&
        previous.height === rect.height
          ? previous
          : { width: rect.width, height: rect.height }
      );
      setViewport((previous) =>
        previous.width === window.innerWidth &&
        previous.height === window.innerHeight
          ? previous
          : { width: window.innerWidth, height: window.innerHeight }
      );
    };
    measure();
    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      observer = new ResizeObserver(measure);
      observer.observe(element);
    }
    window.addEventListener("resize", measure);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [ref]);

  return computePopoverPosition({
    anchor,
    width: size?.width ?? fallback.width,
    height: size?.height ?? fallback.height,
    viewportWidth: viewport.width,
    viewportHeight: viewport.height,
  });
};

export const popoverPositionStyle = (
  position: PopoverPosition
): CSSProperties =>
  ({
    "--comment-popover-left": `${position.left}px`,
    "--comment-popover-top": `${position.top}px`,
  }) as CSSProperties;

/** Shared card styling for the canvas-anchored draft/thread popovers. */
export const commentPopoverClassName =
  "pointer-events-auto fixed top-[var(--comment-popover-top,8px)] left-[var(--comment-popover-left,8px)] z-40 flex max-h-[min(560px,calc(100dvh-24px))] w-[min(340px,calc(100vw-24px))] flex-col gap-3 overflow-y-auto overscroll-contain rounded-xl border border-border bg-popover p-3.5 text-[13px] text-popover-foreground shadow-xl outline-none animate-in fade-in-0 zoom-in-95 duration-150 motion-reduce:animate-none max-[640px]:inset-x-2 max-[640px]:top-auto max-[640px]:bottom-2 max-[640px]:max-h-[min(72dvh,620px)] max-[640px]:w-auto max-[640px]:max-w-none max-[640px]:rounded-2xl";

const FOCUSABLE_SELECTOR = [
  "button:not([disabled])",
  "input:not([disabled])",
  "textarea:not([disabled])",
  "select:not([disabled])",
  "a[href]",
  '[tabindex]:not([tabindex="-1"])',
].join(", ");

export interface TabKeyEvent {
  key: string;
  shiftKey: boolean;
  preventDefault: () => void;
}

/**
 * Keep Tab/Shift+Tab cycling inside a dialog/popover container. Returns true
 * when the event was handled (caller should stop propagation).
 */
export const trapTabKey = (
  container: HTMLElement | null,
  event: TabKeyEvent
): boolean => {
  if (!container || event.key !== "Tab") {
    return false;
  }
  const focusables = Array.from(
    container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)
  ).filter((element) => element.getClientRects().length > 0);
  if (focusables.length === 0) {
    event.preventDefault();
    container.focus();
    return true;
  }
  const first = focusables[0] as HTMLElement;
  const last = focusables[focusables.length - 1] as HTMLElement;
  const active = document.activeElement;
  const activeInside =
    active instanceof Node &&
    container.contains(active) &&
    active !== container;
  if (event.shiftKey) {
    if (!activeInside || active === first) {
      event.preventDefault();
      last.focus();
      return true;
    }
    return false;
  }
  if (!activeInside || active === last) {
    event.preventDefault();
    first.focus();
    return true;
  }
  return false;
};
