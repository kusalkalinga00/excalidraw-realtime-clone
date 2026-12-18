import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import "./client-feedback.css";

export interface ShareButtonProps {
  /** Called after the room link was copied to the clipboard. */
  onCopied: () => void;
}

const LinkIcon = () => (
  <svg
    className="excal-client-share__icon"
    width="13"
    height="13"
    viewBox="0 0 16 16"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.6"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
    focusable="false"
  >
    <path d="M6.6 9.4a3 3 0 0 0 4.2 0l2-2a3 3 0 0 0-4.2-4.2l-1 1" />
    <path d="M9.4 6.6a3 3 0 0 0-4.2 0l-2 2a3 3 0 0 0 4.2 4.2l1-1" />
  </svg>
);

/** Current room URL without any hash fragment. */
const getShareUrl = (href: string): string => {
  const hashIndex = href.indexOf("#");
  return hashIndex === -1 ? href : href.slice(0, hashIndex);
};

/** Legacy clipboard fallback for browsers/contexts without the async API. */
const copyWithExecCommand = (text: string): boolean => {
  if (
    typeof document === "undefined" ||
    typeof document.execCommand !== "function"
  ) {
    return false;
  }
  const textarea = document.createElement("textarea");
  textarea.value = text;
  textarea.setAttribute("readonly", "");
  textarea.setAttribute("aria-hidden", "true");
  textarea.tabIndex = -1;
  textarea.style.position = "fixed";
  textarea.style.top = "0";
  textarea.style.left = "0";
  textarea.style.width = "1px";
  textarea.style.height = "1px";
  textarea.style.padding = "0";
  textarea.style.border = "0";
  textarea.style.opacity = "0";
  textarea.style.pointerEvents = "none";
  document.body.appendChild(textarea);
  try {
    textarea.focus();
    textarea.select();
    textarea.setSelectionRange(0, text.length);
    return document.execCommand("copy");
  } catch {
    return false;
  } finally {
    textarea.remove();
  }
};

const copyText = async (text: string): Promise<boolean> => {
  try {
    if (
      typeof navigator !== "undefined" &&
      navigator.clipboard &&
      typeof navigator.clipboard.writeText === "function"
    ) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Permission/insecure-context rejections fall through to execCommand.
  }
  return copyWithExecCommand(text);
};

/**
 * HUD chip that copies the current room URL. When automatic copying fails it
 * opens a popover with the URL pre-selected for manual copying.
 */
const ShareButton = ({ onCopied }: ShareButtonProps) => {
  const [manualUrl, setManualUrl] = useState<string | null>(null);
  const wrapperRef = useRef<HTMLDivElement | null>(null);
  const chipRef = useRef<HTMLButtonElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const mountedRef = useRef(true);
  const baseId = useId();
  const popoverId = `${baseId}-popover`;
  const titleId = `${baseId}-title`;
  const descriptionId = `${baseId}-description`;
  const inputId = `${baseId}-input`;

  useEffect(
    () => () => {
      mountedRef.current = false;
    },
    []
  );

  const closePopover = useCallback((returnFocus = true) => {
    setManualUrl(null);
    if (returnFocus) {
      chipRef.current?.focus();
    }
  }, []);

  // Select the fallback URL as soon as it appears and close on Escape/outside.
  useEffect(() => {
    if (manualUrl === null) {
      return;
    }
    const frame = requestAnimationFrame(() => {
      const input = inputRef.current;
      if (input) {
        input.focus();
        input.select();
        input.setSelectionRange(0, input.value.length);
      }
    });
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
      closePopover();
    };
    const handlePointerDown = (event: PointerEvent) => {
      const wrapper = wrapperRef.current;
      if (
        wrapper &&
        event.target instanceof Node &&
        !wrapper.contains(event.target)
      ) {
        closePopover(false);
      }
    };
    document.addEventListener("keydown", handleKeyDown, true);
    document.addEventListener("pointerdown", handlePointerDown, true);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener("keydown", handleKeyDown, true);
      document.removeEventListener("pointerdown", handlePointerDown, true);
    };
  }, [manualUrl, closePopover]);

  const handleShare = async () => {
    const url = getShareUrl(window.location.href);
    const copied = await copyText(url);
    if (!mountedRef.current) {
      return;
    }
    if (copied) {
      setManualUrl(null);
      chipRef.current?.focus();
      onCopied();
    } else {
      setManualUrl(url);
    }
  };

  const chipLabel = "Copy room link";

  return (
    <div className="excal-client-share" ref={wrapperRef}>
      <button
        ref={chipRef}
        type="button"
        className="excal-client-share__chip"
        aria-label={chipLabel}
        title={chipLabel}
        aria-haspopup="dialog"
        aria-expanded={manualUrl !== null}
        aria-controls={manualUrl !== null ? popoverId : undefined}
        onClick={() => {
          void handleShare();
        }}
      >
        <LinkIcon />
        <span className="excal-client-share__chip-label">Share</span>
      </button>

      {manualUrl !== null ? (
        <div
          id={popoverId}
          className="excal-client-share__popover"
          role="dialog"
          aria-labelledby={titleId}
          aria-describedby={descriptionId}
        >
          <h2 id={titleId} className="excal-client-share__title">
            Copy room link
          </h2>
          <p id={descriptionId} className="excal-client-share__description">
            Couldn't copy the link automatically. Select the URL below and copy
            it manually.
          </p>
          <div className="excal-client-share__field">
            <input
              ref={inputRef}
              id={inputId}
              className="excal-client-share__input"
              type="text"
              readOnly
              value={manualUrl}
              aria-label="Room link"
              onFocus={(event) => event.currentTarget.select()}
            />
          </div>
          <div className="excal-client-share__actions">
            <button
              type="button"
              className="excal-client-share__button"
              onClick={() => closePopover()}
            >
              Close
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
};

export default ShareButton;
