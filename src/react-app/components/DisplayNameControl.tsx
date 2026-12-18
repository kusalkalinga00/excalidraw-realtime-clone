import { useCallback, useEffect, useId, useRef, useState } from "react";
import type { FormEvent } from "react";
import {
  getGuestDisplayName,
  setDisplayName,
  validateDisplayName,
} from "../presence";
import "./client-feedback.css";

export interface DisplayNameControlProps {
  userId: string;
  displayName: string | null;
}

const normalizeDisplayName = (name: string | null): string | null => {
  if (typeof name !== "string") {
    return null;
  }
  const trimmed = name.trim();
  return trimmed.length > 0 ? trimmed : null;
};

/**
 * HUD chip showing the local user's display name (or derived Guest name) and
 * a small dialog for setting or clearing it. Available to viewers too.
 */
const DisplayNameControl = ({ userId, displayName }: DisplayNameControlProps) => {
  const customName = normalizeDisplayName(displayName);
  const guestName = getGuestDisplayName(userId);
  const effectiveName = customName ?? guestName;
  const chipText = `You: ${effectiveName}`;

  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState("");
  const [error, setError] = useState<string | null>(null);

  const baseId = useId();
  const dialogId = `${baseId}-dialog`;
  const titleId = `${baseId}-title`;
  const descriptionId = `${baseId}-description`;
  const inputId = `${baseId}-input`;
  const hintId = `${baseId}-hint`;
  const errorId = `${baseId}-error`;

  const containerRef = useRef<HTMLDivElement | null>(null);
  const chipRef = useRef<HTMLButtonElement | null>(null);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const openRef = useRef(open);
  openRef.current = open;

  const resetTransient = useCallback(() => {
    setDraft("");
    setError(null);
  }, []);

  const closeDialog = useCallback(
    (returnFocus = true) => {
      const wasOpen = openRef.current;
      setOpen(false);
      resetTransient();
      if (returnFocus && wasOpen) {
        chipRef.current?.focus();
      }
    },
    [resetTransient]
  );

  const openDialog = useCallback(() => {
    setDraft(customName ?? "");
    setError(null);
    setOpen(true);
  }, [customName]);

  // Escape / outside pointer closes the popover; capture listeners prevent
  // Excalidraw shortcuts from handling Escape while it is open.
  useEffect(() => {
    if (!open) {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
      closeDialog();
    };
    const handlePointerDown = (event: PointerEvent) => {
      const container = containerRef.current;
      if (
        container &&
        event.target instanceof Node &&
        !container.contains(event.target)
      ) {
        closeDialog(false);
      }
    };
    document.addEventListener("keydown", handleKeyDown, true);
    document.addEventListener("pointerdown", handlePointerDown, true);
    return () => {
      document.removeEventListener("keydown", handleKeyDown, true);
      document.removeEventListener("pointerdown", handlePointerDown, true);
    };
  }, [open, closeDialog]);

  useEffect(() => {
    if (!open) {
      return;
    }
    const frame = requestAnimationFrame(() => {
      const input = inputRef.current;
      if (input) {
        input.focus();
        input.select();
      } else {
        dialogRef.current?.focus();
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [open]);

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const validation = validateDisplayName(draft);
    if (!validation.ok) {
      setError(validation.error);
      inputRef.current?.focus();
      return;
    }
    setDisplayName(validation.name);
    closeDialog();
  };

  const handleClear = () => {
    setDisplayName(null);
    closeDialog();
  };

  const chipLabel = `Your display name: ${effectiveName}. Edit display name`;

  return (
    <div className="excal-client-display-name" ref={containerRef}>
      <button
        ref={chipRef}
        type="button"
        className="excal-client-display-name__chip"
        data-display-name-state={customName ? "custom" : "guest"}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? dialogId : undefined}
        aria-label={chipLabel}
        title={chipText}
        onClick={() => (open ? closeDialog(false) : openDialog())}
      >
        <span className="excal-client-display-name__chip-label">
          {chipText}
        </span>
      </button>

      {open ? (
        <div
          ref={dialogRef}
          id={dialogId}
          className="excal-client-display-name__popover"
          role="dialog"
          aria-labelledby={titleId}
          aria-describedby={descriptionId}
          tabIndex={-1}
        >
          <h2 id={titleId} className="excal-client-display-name__title">
            Display name
          </h2>
          <p
            id={descriptionId}
            className="excal-client-display-name__description"
          >
            Shown next to your cursor to others in this room.
          </p>
          <form
            className="excal-client-display-name__form"
            onSubmit={handleSubmit}
            noValidate
          >
            <label
              className="excal-client-display-name__field-label"
              htmlFor={inputId}
            >
              Your name
            </label>
            <input
              ref={inputRef}
              id={inputId}
              className="excal-client-display-name__input"
              type="text"
              value={draft}
              onChange={(event) => {
                setDraft(event.target.value);
                if (error) {
                  setError(null);
                }
              }}
              placeholder={guestName}
              autoComplete="off"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              aria-invalid={error ? "true" : undefined}
              aria-describedby={`${hintId}${error ? ` ${errorId}` : ""}`}
            />
            <p id={hintId} className="excal-client-display-name__hint">
              Leave blank to use your guest name ({guestName}).
            </p>
            {error ? (
              <p
                id={errorId}
                className="excal-client-display-name__error"
                role="alert"
              >
                {error}
              </p>
            ) : null}
            <div className="excal-client-display-name__actions">
              <button
                type="submit"
                className="excal-client-display-name__button excal-client-display-name__button--primary"
              >
                Save
              </button>
              {customName !== null ? (
                <button
                  type="button"
                  className="excal-client-display-name__button"
                  onClick={handleClear}
                >
                  Clear name
                </button>
              ) : null}
              <button
                type="button"
                className="excal-client-display-name__button"
                onClick={() => closeDialog()}
              >
                Cancel
              </button>
            </div>
          </form>
        </div>
      ) : null}
    </div>
  );
};

export default DisplayNameControl;
