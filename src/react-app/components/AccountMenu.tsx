import { useCallback, useEffect, useId, useRef, useState } from "react";
import { Link } from "@tanstack/react-router";
import { useAccount } from "../account-context";
import { mapAccountErrorMessage } from "../account-ui";
import "./home.css";
import "./account.css";

export interface AccountMenuProps {
  /** Hide the Dashboard link when already on the dashboard. */
  hideDashboardLink?: boolean;
}

const accountLabel = (displayName: string | null, email: string): string =>
  displayName && displayName.trim().length > 0 ? displayName : email;

const AccountMenu = ({ hideDashboardLink = false }: AccountMenuProps) => {
  const { enabled, status, user, signOut } = useAccount();
  const [open, setOpen] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const [signOutError, setSignOutError] = useState<string | null>(null);

  const baseId = useId();
  const popoverId = `${baseId}-popover`;
  const identityId = `${baseId}-identity`;

  const containerRef = useRef<HTMLDivElement | null>(null);
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const openRef = useRef(open);
  openRef.current = open;

  const close = useCallback((returnFocus = true) => {
    const wasOpen = openRef.current;
    setOpen(false);
    setSignOutError(null);
    if (returnFocus && wasOpen) {
      buttonRef.current?.focus();
    }
  }, []);

  useEffect(() => {
    if (!open) {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") {
        return;
      }
      event.preventDefault();
      close();
    };
    const handlePointerDown = (event: PointerEvent) => {
      const container = containerRef.current;
      if (
        container &&
        event.target instanceof Node &&
        !container.contains(event.target)
      ) {
        close(false);
      }
    };
    document.addEventListener("keydown", handleKeyDown);
    document.addEventListener("pointerdown", handlePointerDown);
    return () => {
      document.removeEventListener("keydown", handleKeyDown);
      document.removeEventListener("pointerdown", handlePointerDown);
    };
  }, [open, close]);

  useEffect(() => {
    if (!open) {
      return;
    }
    const frame = requestAnimationFrame(() => {
      popoverRef.current?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [open]);

  // Close the menu if the account signs out or accounts get disabled.
  useEffect(() => {
    if (!enabled || status !== "signed-in") {
      setOpen(false);
      setSignOutError(null);
    }
  }, [enabled, status]);

  if (!enabled || status !== "signed-in" || !user) {
    return null;
  }

  const label = accountLabel(user.displayName, user.email);
  const initial = label.slice(0, 1).toUpperCase() || "?";

  const handleSignOut = async () => {
    if (signingOut) {
      return;
    }
    setSignOutError(null);
    setSigningOut(true);
    try {
      await signOut();
      setOpen(false);
    } catch (error) {
      setSignOutError(
        mapAccountErrorMessage(
          error,
          "Couldn't sign out. Check your connection and try again."
        )
      );
    } finally {
      setSigningOut(false);
    }
  };

  return (
    <div className="account-menu" ref={containerRef}>
      <button
        ref={buttonRef}
        type="button"
        className="account-menu__button"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? popoverId : undefined}
        aria-label={`Account menu for ${user.email}`}
        title={user.email}
        onClick={() => {
          setSignOutError(null);
          if (open) {
            close(false);
          } else {
            setOpen(true);
          }
        }}
      >
        <span className="account-menu__avatar" aria-hidden="true">
          {initial}
        </span>
        <span className="account-menu__name">{label}</span>
        <svg
          className="account-menu__chevron"
          viewBox="0 0 12 12"
          width="12"
          height="12"
          aria-hidden="true"
          focusable="false"
        >
          <path
            d="M2.5 4.5 6 8l3.5-3.5"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </button>

      {open ? (
        <div
          ref={popoverRef}
          id={popoverId}
          className="account-menu__popover"
          role="dialog"
          aria-label="Account"
          aria-describedby={identityId}
          tabIndex={-1}
        >
          <div id={identityId} className="account-menu__identity">
            <p className="account-menu__identity-name">
              {user.displayName ?? "Signed in"}
            </p>
            <p className="account-menu__email">{user.email}</p>
          </div>
          {signOutError ? (
            <p className="account-menu__error" role="alert">
              {signOutError}
            </p>
          ) : null}
          <div className="account-menu__actions">
            {hideDashboardLink ? null : (
              <Link
                to="/dashboard"
                className="account-menu__item"
                onClick={() => close(false)}
              >
                Dashboard
              </Link>
            )}
            <button
              type="button"
              className="account-menu__item account-menu__item--danger"
              onClick={() => {
                void handleSignOut();
              }}
              disabled={signingOut}
            >
              {signingOut ? "Signing out…" : "Sign out"}
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
};

export default AccountMenu;
