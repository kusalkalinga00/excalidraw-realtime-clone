import { useCallback, useEffect, useId, useRef, useState } from "react";
import type { FormEvent } from "react";
import { Link } from "@tanstack/react-router";
import { useAccount } from "../account-context";
import { mapAccountErrorMessage } from "../account-ui";
import {
  getGuestDisplayName,
  setDisplayName,
  validateDisplayName,
} from "../presence";
import "./client-feedback.css";

export interface DisplayNameControlProps {
  userId: string;
  displayName: string | null;
  /** Same-origin path to return to after signing in from the HUD popover. */
  signInNext?: string;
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
 *
 * Account controls (signed-in email + Dashboard/Sign out, or Sign in) live
 * inside this popover so the top HUD strip keeps its existing chip count and
 * continues to fit 375px-wide viewports.
 */
const DisplayNameControl = ({
  userId,
  displayName,
  signInNext,
}: DisplayNameControlProps) => {
  const account = useAccount();
  const accountUser =
    account.enabled && account.status === "signed-in" ? account.user : null;
  const signedIn = accountUser !== null;
  const showSignIn = account.enabled && account.status === "signed-out";

  const customName = normalizeDisplayName(displayName);
  const guestName = getGuestDisplayName(userId);
  const effectiveName = customName ?? guestName;
  const chipText = `You: ${effectiveName}`;

  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [signingOut, setSigningOut] = useState(false);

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

  const busy = saving || signingOut;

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

  const saveAccountDisplayName = async (name: string | null) => {
    setSaving(true);
    setError(null);
    try {
      await account.updateDisplayName(name);
      closeDialog();
    } catch (err) {
      setError(
        mapAccountErrorMessage(
          err,
          "Couldn't save your display name. Try again."
        )
      );
    } finally {
      setSaving(false);
    }
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy) {
      return;
    }
    const validation = validateDisplayName(draft);
    if (!validation.ok) {
      setError(validation.error);
      inputRef.current?.focus();
      return;
    }
    if (signedIn) {
      void saveAccountDisplayName(validation.name);
      return;
    }
    setDisplayName(validation.name);
    closeDialog();
  };

  const handleClear = () => {
    if (busy) {
      return;
    }
    if (signedIn) {
      void saveAccountDisplayName(null);
      return;
    }
    setDisplayName(null);
    closeDialog();
  };

  const handleSignOut = async () => {
    if (busy) {
      return;
    }
    setSigningOut(true);
    setError(null);
    try {
      await account.signOut();
      closeDialog();
    } catch (err) {
      setError(
        mapAccountErrorMessage(
          err,
          "Couldn't sign out. Check your connection and try again."
        )
      );
    } finally {
      setSigningOut(false);
    }
  };

  const chipLabel = `Your display name: ${effectiveName}. Edit display name`;
  const chipTitle = accountUser
    ? `${chipText} · ${accountUser.email}`
    : chipText;

  return (
    <div className="excal-client-display-name" ref={containerRef}>
      <button
        ref={chipRef}
        type="button"
        className="excal-client-display-name__chip"
        data-display-name-state={customName ? "custom" : "guest"}
        data-account-state={signedIn ? "signed-in" : undefined}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? dialogId : undefined}
        aria-label={chipLabel}
        title={chipTitle}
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
            Shown next to your cursor to others in this room
            {signedIn ? ", and saved to your account." : "."}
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
              disabled={saving}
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
                disabled={busy}
              >
                {saving ? "Saving…" : "Save"}
              </button>
              {customName !== null ? (
                <button
                  type="button"
                  className="excal-client-display-name__button"
                  onClick={handleClear}
                  disabled={busy}
                >
                  Clear name
                </button>
              ) : null}
              <button
                type="button"
                className="excal-client-display-name__button"
                onClick={() => closeDialog()}
                disabled={busy}
              >
                Cancel
              </button>
            </div>
          </form>

          {accountUser ? (
            <div className="excal-client-display-name__account">
              <p className="excal-client-display-name__account-text">
                Signed in as <strong>{accountUser.email}</strong>
              </p>
              <div className="excal-client-display-name__account-actions">
                <Link
                  to="/dashboard"
                  className="excal-client-display-name__account-link"
                  onClick={() => closeDialog(false)}
                >
                  Dashboard
                </Link>
                <button
                  type="button"
                  className="excal-client-display-name__button"
                  onClick={() => {
                    void handleSignOut();
                  }}
                  disabled={busy}
                >
                  {signingOut ? "Signing out…" : "Sign out"}
                </button>
              </div>
            </div>
          ) : showSignIn ? (
            <div className="excal-client-display-name__account">
              <p className="excal-client-display-name__account-text">
                Sign in to keep your rooms and display name across devices.
              </p>
              <div className="excal-client-display-name__account-actions">
                <Link
                  to="/login"
                  search={{ next: signInNext ?? "/" }}
                  className="excal-client-display-name__account-link"
                  onClick={() => closeDialog(false)}
                >
                  Sign in
                </Link>
              </div>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
};

export default DisplayNameControl;
