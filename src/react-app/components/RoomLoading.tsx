import { useEffect, useState } from "react";
import "./client-feedback.css";

export interface RoomLoadingProps {
  /** True until the first room snapshot has been applied. */
  visible: boolean;
}

/** Keep in sync with the `--leaving` fade-out animation duration in CSS. */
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
      className={`excal-client-loading${
        leaving ? " excal-client-loading--leaving" : ""
      }`}
      role="status"
      aria-live="polite"
      aria-atomic="true"
    >
      <div className="excal-client-loading__card">
        <span className="excal-client-loading__spinner" aria-hidden="true" />
        <span className="excal-client-loading__label">Loading room…</span>
      </div>
    </div>
  );
};

export default RoomLoading;
