import { useEffect, useState } from "react";

export interface RoomLoadingProps {
  /** True until the first room snapshot has been applied. */
  visible: boolean;
}

/** Keep in sync with the fade-out duration utility below (`duration-[180ms]`). */
const LOADING_FADE_OUT_MS = 180;

const prefersReducedMotion = (): boolean => {
  try {
    return (
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches
    );
  } catch {
    return false;
  }
};

/**
 * Non-blocking centered loading card shown while the room waits for its first
 * snapshot. The container ignores pointer events so the HUD stays usable, and
 * fades out (instantly under reduced motion) once hydrated.
 */
const RoomLoading = ({ visible }: RoomLoadingProps) => {
  const [rendered, setRendered] = useState(visible);
  const [leaving, setLeaving] = useState(false);

  useEffect(() => {
    if (visible) {
      setRendered(true);
      setLeaving(false);
      return;
    }
    if (!rendered) {
      return;
    }
    if (prefersReducedMotion()) {
      setRendered(false);
      setLeaving(false);
      return;
    }
    setLeaving(true);
    const timer = setTimeout(() => {
      setRendered(false);
      setLeaving(false);
    }, LOADING_FADE_OUT_MS);
    return () => clearTimeout(timer);
  }, [visible, rendered]);

  if (!rendered) {
    return null;
  }

  return (
    <div
      className={`pointer-events-none fixed inset-0 z-10 flex items-center justify-center p-4 motion-reduce:animate-none ${
        leaving
          ? "animate-out fade-out-0 fill-mode-forwards duration-[180ms] ease-in"
          : "animate-in fade-in-0 fill-mode-both duration-[180ms] ease-out"
      }`}
      role="status"
      aria-live="polite"
      aria-atomic="true"
    >
      <div className="inline-flex items-center gap-2 rounded-full border border-white/15 bg-zinc-900/85 px-3.5 py-2 text-[13px] font-medium text-slate-50 shadow-lg backdrop-blur-sm">
        <span
          className="size-3 shrink-0 animate-spin rounded-full border-2 border-white/25 border-t-blue-300 motion-reduce:animate-none"
          aria-hidden="true"
        />
        <span>Loading room…</span>
      </div>
    </div>
  );
};

export default RoomLoading;
