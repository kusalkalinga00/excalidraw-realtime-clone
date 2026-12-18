import { useCallback, useEffect, useId, useRef, useState } from "react";
import type { FormEvent } from "react";
import {
  getAccessMode,
  validateNewPassphraseInput,
  validateUnlockPassphraseInput,
  type RoomAccessState,
} from "../room-access";
import "./client-feedback.css";

export type AccessDialogResult =
  | { ok: true }
  | { ok: false; message: string };

export interface AccessControlProps {
  access: RoomAccessState;
  onUnlock: (passphrase: string) => Promise<AccessDialogResult>;
  onSetPassphrase: (passphrase: string) => Promise<AccessDialogResult>;
  onRemovePassphrase: () => Promise<AccessDialogResult>;
}

type BusyAction = "unlock" | "set" | "remove" | null;

const LockIcon = ({ open }: { open: boolean }) => (
  <svg
    className="excal-client-access__icon"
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
    <rect x="3" y="6.5" width="10" height="7" rx="1.6" />
    {open ? (
      <path d="M5.2 6.5V4.8a2.9 2.9 0 0 1 5.3-1.7" />
    ) : (
      <path d="M5.2 6.5V4.8a2.9 2.9 0 0 1 5.8 0v1.7" />
    )}
  </svg>
);

/**
 * Interactive room access chip + popover. Sits beside the passive connection
 * badge; keeps passphrases in memory only until the parent persists them on a
 * confirmed editor role.
 */
const AccessControl = ({
  access,
  onUnlock,
  onSetPassphrase,
  onRemovePassphrase,
}: AccessControlProps) => {
  const mode = getAccessMode(access);
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState("");
  const [showPassphrase, setShowPassphrase] = useState(false);
  const [busy, setBusy] = useState<BusyAction>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirmingRemove, setConfirmingRemove] = useState(false);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const chipRef = useRef<HTMLButtonElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const confirmButtonRef = useRef<HTMLButtonElement | null>(null);
  const mountedRef = useRef(true);
  const openRef = useRef(open);
  const busyRef = useRef<BusyAction>(busy);
  const errorRef = useRef<string | null>(error);
  openRef.current = open;
  busyRef.current = busy;
  errorRef.current = error;

  const baseId = useId();
  const dialogId = `${baseId}-dialog`;
  const titleId = `${baseId}-title`;
  const descriptionId = `${baseId}-description`;
  const inputId = `${baseId}-input`;
  const inputHintId = `${baseId}-hint`;
  const errorId = `${baseId}-error`;

  useEffect(
    () => () => {
      mountedRef.current = false;
    },
    []
  );

  const resetTransient = useCallback(() => {
    setValue("");
    setShowPassphrase(false);
    setError(null);
    setConfirmingRemove(false);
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
    resetTransient();
    setOpen(true);
  }, [resetTransient]);

  // Reset transient form state when the room's access mode changes underneath
  // an open dialog (for example an external downgrade or passphrase removal).
  // Skip while a request is in flight, and keep an inline request error (for
  // example a 401 that also flips the role to viewer) visible after settling.
  useEffect(() => {
    if (busyRef.current !== null) {
      return;
    }
    if (errorRef.current !== null) {
      setValue("");
      setShowPassphrase(false);
      setConfirmingRemove(false);
      return;
    }
    resetTransient();
  }, [mode, resetTransient]);

  // Escape / outside pointer closes the popover; capture listeners prevent
  // Excalidraw shortcuts from handling the Escape key.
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

  // Focus the passphrase input (or the confirm button/dialog) when opened.
  useEffect(() => {
    if (!open) {
      return;
    }
    const frame = requestAnimationFrame(() => {
      if (confirmingRemove) {
        confirmButtonRef.current?.focus();
        return;
      }
      if (inputRef.current && !inputRef.current.disabled) {
        inputRef.current.focus();
        return;
      }
      dialogRef.current?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [open, confirmingRemove]);

  const handleUnlock = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) {
      return;
    }
    const validation = validateUnlockPassphraseInput(value);
    if (!validation.ok) {
      setError(validation.message);
      inputRef.current?.focus();
      return;
    }
    setError(null);
    setBusy("unlock");
    const result = await onUnlock(validation.value);
    if (!mountedRef.current) {
      return;
    }
    setBusy(null);
    if (result.ok) {
      closeDialog();
    } else {
      setError(result.message);
      inputRef.current?.focus();
    }
  };

  const handleSet = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) {
      return;
    }
    const validation = validateNewPassphraseInput(value);
    if (!validation.ok) {
      setError(validation.message);
      inputRef.current?.focus();
      return;
    }
    setError(null);
    setBusy("set");
    const result = await onSetPassphrase(validation.value);
    if (!mountedRef.current) {
      return;
    }
    setBusy(null);
    if (result.ok) {
      closeDialog();
    } else {
      setError(result.message);
      inputRef.current?.focus();
    }
  };

  const handleRemove = async () => {
    if (busy) {
      return;
    }
    setError(null);
    setBusy("remove");
    const result = await onRemovePassphrase();
    if (!mountedRef.current) {
      return;
    }
    setBusy(null);
    if (result.ok) {
      closeDialog();
    } else {
      setConfirmingRemove(false);
      setError(result.message);
    }
  };

  const chipLabel =
    mode === "viewer"
      ? "Room access: view only. Open access options"
      : mode === "editor-locked"
        ? "Room access: editing with passphrase. Open access options"
        : "Room access: editing, open room. Open access options";
  const chipText = mode === "viewer" ? "View only" : "Editing";
  const isBusy = busy !== null;
  const showUnlock = mode === "viewer";
  const showSet = mode === "editor-open";
  const showLocked = mode === "editor-locked";

  return (
    <div
      className={`excal-client-access excal-client-access--${mode}`}
      ref={containerRef}
    >
      <button
        ref={chipRef}
        type="button"
        className="excal-client-access__chip"
        data-access-state={mode}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? dialogId : undefined}
        aria-label={chipLabel}
        title={chipLabel}
        onClick={() => (open ? closeDialog(false) : openDialog())}
      >
        <LockIcon open={mode === "editor-open"} />
        <span className="excal-client-access__chip-label">{chipText}</span>
      </button>

      {open ? (
        <div
          ref={dialogRef}
          id={dialogId}
          className="excal-client-access__popover"
          role="dialog"
          aria-labelledby={titleId}
          aria-describedby={descriptionId}
          aria-busy={isBusy ? "true" : undefined}
          tabIndex={-1}
        >
          <h2 id={titleId} className="excal-client-access__title">
            {showUnlock
              ? "View only"
              : showLocked
                ? "Editing is protected"
                : "Room is open to edit"}
          </h2>
          <p id={descriptionId} className="excal-client-access__description">
            {showUnlock
              ? "Share the room link for viewing. Send the passphrase separately to let someone edit."
              : showLocked
                ? "Anyone with the link can view and download. Share the passphrase separately to let others edit."
                : "Anyone with the link can edit. Set a passphrase to require it for editing; people with the link can still view and download."}
          </p>

          {showUnlock || showSet || (showLocked && !confirmingRemove) ? (
            <form
              className="excal-client-access__form"
              onSubmit={showUnlock ? handleUnlock : handleSet}
              noValidate
            >
              <label
                className="excal-client-access__label"
                htmlFor={inputId}
              >
                {showUnlock ? "Room passphrase" : "New passphrase"}
              </label>
              <div className="excal-client-access__field">
                <input
                  ref={inputRef}
                  id={inputId}
                  className="excal-client-access__input"
                  type={showPassphrase ? "text" : "password"}
                  value={value}
                  onChange={(event) => setValue(event.target.value)}
                  autoComplete="off"
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  maxLength={128}
                  disabled={isBusy}
                  aria-invalid={error ? "true" : undefined}
                  aria-describedby={`${inputHintId}${error ? ` ${errorId}` : ""}`}
                />
                <button
                  type="button"
                  className="excal-client-access__toggle"
                  aria-label={
                    showPassphrase ? "Hide passphrase" : "Show passphrase"
                  }
                  aria-pressed={showPassphrase}
                  disabled={isBusy}
                  onClick={() => setShowPassphrase((current) => !current)}
                >
                  {showPassphrase ? "Hide" : "Show"}
                </button>
              </div>
              <p id={inputHintId} className="excal-client-access__hint">
                {showUnlock
                  ? "Enter the passphrase shared with you."
                  : "8–128 characters. Share it separately from the room link."}
              </p>

              {error ? (
                <p
                  id={errorId}
                  className="excal-client-access__error"
                  role="alert"
                >
                  {error}
                </p>
              ) : null}

              <div className="excal-client-access__actions">
                <button
                  type="submit"
                  className="excal-client-access__button excal-client-access__button--primary"
                  disabled={isBusy}
                >
                  {showUnlock
                    ? busy === "unlock"
                      ? "Unlocking…"
                      : "Unlock editing"
                    : busy === "set"
                      ? "Saving…"
                      : showSet
                        ? "Set passphrase"
                        : "Change passphrase"}
                </button>
                <button
                  type="button"
                  className="excal-client-access__button"
                  disabled={isBusy}
                  onClick={() => closeDialog()}
                >
                  Cancel
                </button>
              </div>
            </form>
          ) : null}

          {showLocked && !confirmingRemove ? (
            <div className="excal-client-access__remove">
              <button
                type="button"
                className="excal-client-access__button excal-client-access__button--danger"
                disabled={isBusy}
                onClick={() => {
                  setError(null);
                  setConfirmingRemove(true);
                }}
              >
                Remove passphrase
              </button>
            </div>
          ) : null}

          {showLocked && confirmingRemove ? (
            <div className="excal-client-access__confirm">
              <p className="excal-client-access__confirm-text">
                Remove the passphrase? Anyone with the link will be able to
                edit.
              </p>
              {error ? (
                <p className="excal-client-access__error" role="alert">
                  {error}
                </p>
              ) : null}
              <div className="excal-client-access__actions">
                <button
                  ref={confirmButtonRef}
                  type="button"
                  className="excal-client-access__button excal-client-access__button--danger"
                  disabled={isBusy}
                  onClick={handleRemove}
                >
                  {busy === "remove" ? "Removing…" : "Remove passphrase"}
                </button>
                <button
                  type="button"
                  className="excal-client-access__button"
                  disabled={isBusy}
                  onClick={() => {
                    setConfirmingRemove(false);
                    setError(null);
                  }}
                >
                  Cancel
                </button>
              </div>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
};

export default AccessControl;
