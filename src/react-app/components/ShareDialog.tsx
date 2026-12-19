import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import type {
  RoomLinksState,
  ShareLinkKind,
  ViewAccess,
} from "../../types/event.schema";
import { copyText } from "../clipboard";
import { buildShareUrl, type CreatedRoomLinks } from "../link-tokens";
import type { RoomAccessState } from "../room-access";
import {
  LINK_ONLY_CONFIRM_TEXT,
  RESET_LINK_CONFIRM_TEXT,
  VIEW_ACCESS_OPTIONS,
  describeLinkRole,
  describeRoomAccessNote,
  describeShareAccessLine,
  getLinkRowState,
  getShareDialogMode,
} from "../share-links-ui";
import "./client-feedback.css";

export type ShareActionResult = { ok: true } | { ok: false; message: string };

export interface ShareDialogProps {
  roomId: string;
  access: RoomAccessState;
  hasCredential: boolean;
  ownLinkToken: string | null;
  linksState: RoomLinksState | null;
  createdLinks: CreatedRoomLinks;
  linksLoading: boolean;
  linksLoadError: string | null;
  onRefreshLinks: () => void;
  onCreateLink: (kind: ShareLinkKind) => Promise<ShareActionResult>;
  onRotateLink: (kind: ShareLinkKind) => Promise<ShareActionResult>;
  onRevokeLink: (kind: ShareLinkKind) => Promise<ShareActionResult>;
  onSetViewAccess: (viewAccess: ViewAccess) => Promise<ShareActionResult>;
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

const getOrigin = (): string =>
  typeof window !== "undefined" ? window.location.origin : "";

const LINK_LABELS: Record<ShareLinkKind, string> = {
  view: "View link",
  edit: "Edit link",
};

/**
 * HUD Share chip + share dialog: members can copy the room link; editors who
 * can manage links get access-mode and view/edit link controls.
 */
const ShareDialog = ({
  roomId,
  access,
  hasCredential,
  ownLinkToken,
  linksState,
  createdLinks,
  linksLoading,
  linksLoadError,
  onRefreshLinks,
  onCreateLink,
  onRotateLink,
  onRevokeLink,
  onSetViewAccess,
  onCopied,
}: ShareDialogProps) => {
  const [open, setOpen] = useState(false);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirmingLinkOnly, setConfirmingLinkOnly] = useState(false);
  const [confirmingResetKind, setConfirmingResetKind] =
    useState<ShareLinkKind | null>(null);
  const [manualCopyUrl, setManualCopyUrl] = useState<string | null>(null);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const chipRef = useRef<HTMLButtonElement | null>(null);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const manualInputRef = useRef<HTMLInputElement | null>(null);
  const linkOnlyConfirmRef = useRef<HTMLButtonElement | null>(null);
  const resetConfirmRef = useRef<HTMLButtonElement | null>(null);
  const mountedRef = useRef(true);
  const openRef = useRef(open);
  openRef.current = open;

  const baseId = useId();
  const dialogId = `${baseId}-dialog`;
  const titleId = `${baseId}-title`;
  const descriptionId = `${baseId}-description`;
  const errorId = `${baseId}-error`;
  const manualInputId = `${baseId}-manual`;

  useEffect(
    () => () => {
      mountedRef.current = false;
    },
    []
  );

  const resetTransient = useCallback(() => {
    setError(null);
    setConfirmingLinkOnly(false);
    setConfirmingResetKind(null);
    setManualCopyUrl(null);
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
    onRefreshLinks();
  }, [onRefreshLinks, resetTransient]);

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

  useEffect(() => {
    if (!open) {
      return;
    }
    const frame = requestAnimationFrame(() => {
      if (manualCopyUrl !== null && manualInputRef.current) {
        manualInputRef.current.focus();
        manualInputRef.current.select();
        return;
      }
      dialogRef.current?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [open, manualCopyUrl]);

  useEffect(() => {
    if (!open) {
      return;
    }
    const frame = requestAnimationFrame(() => {
      if (confirmingResetKind !== null) {
        resetConfirmRef.current?.focus();
      } else if (confirmingLinkOnly) {
        linkOnlyConfirmRef.current?.focus();
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [open, confirmingLinkOnly, confirmingResetKind]);

  const viewAccess = linksState?.viewAccess ?? null;
  const effectiveHasCredential = hasCredential || access.owner === true;
  const mode = getShareDialogMode({
    accessReady: access.ready,
    role: access.role,
    protectedRoom: access.protected,
    viewAccess,
    links: linksState?.links ?? null,
    hasCredential: effectiveHasCredential,
  });

  // A live update can resolve a pending confirmation (for example another
  // tab switches the access mode).
  useEffect(() => {
    if (viewAccess === "link") {
      setConfirmingLinkOnly(false);
    }
  }, [viewAccess]);

  useEffect(() => {
    if (!open) {
      return;
    }
    setConfirmingLinkOnly(false);
    setConfirmingResetKind(null);
  }, [mode, open]);

  const isBusy = busyAction !== null;

  const handleCopy = async (url: string) => {
    setError(null);
    const copied = await copyText(url);
    if (!mountedRef.current) {
      return;
    }
    if (copied) {
      setManualCopyUrl(null);
      onCopied();
    } else {
      setManualCopyUrl(url);
    }
  };

  const runAction = async (
    action: string,
    task: () => Promise<ShareActionResult>
  ) => {
    if (busyAction !== null) {
      return;
    }
    setError(null);
    setBusyAction(action);
    const result = await task();
    if (!mountedRef.current) {
      return;
    }
    setBusyAction(null);
    if (!result.ok) {
      setError(result.message);
    }
  };

  const handleSetAccess = async (next: ViewAccess) => {
    setConfirmingLinkOnly(false);
    await runAction(`access:${next}`, () => onSetViewAccess(next));
  };

  const memberUrl = buildShareUrl(getOrigin(), roomId, ownLinkToken);
  const memberLine = describeShareAccessLine({
    protectedRoom: access.protected,
    viewAccess,
    role: access.role,
    joinedWithLink: Boolean(ownLinkToken),
  });
  const chipLabel = "Share room";

  const renderManualCopy = () =>
    manualCopyUrl !== null ? (
      <div className="excal-client-share__manual">
        <p className="excal-client-share__hint">
          Couldn't copy the link automatically. Select the link below and copy
          it manually.
        </p>
        <input
          ref={manualInputRef}
          id={manualInputId}
          className="excal-client-share__input"
          type="text"
          readOnly
          value={manualCopyUrl}
          aria-label="Room link"
          onFocus={(event) => event.currentTarget.select()}
        />
      </div>
    ) : null;

  const renderLinkRow = (kind: ShareLinkKind) => {
    if (viewAccess === null) {
      return null;
    }
    const row = getLinkRowState(kind, linksState, createdLinks);
    const roleText = describeLinkRole({
      kind,
      protectedRoom: access.protected,
      viewAccess,
    });
    const createAction = `create:${kind}`;
    const rotateAction = `rotate:${kind}`;
    const revokeAction = `revoke:${kind}`;
    return (
      <div
        key={kind}
        className="excal-client-share__link-row"
        data-link-kind={kind}
      >
        <div className="excal-client-share__link-header">
          <h3 className="excal-client-share__link-title">
            {LINK_LABELS[kind]}
          </h3>
          <span
            className={`excal-client-share__status${
              row.active ? " excal-client-share__status--active" : ""
            }`}
          >
            {row.statusLabel}
          </span>
        </div>
        <p className="excal-client-share__link-role">{roleText}</p>
        <div className="excal-client-share__link-actions">
          {!row.active ? (
            <button
              type="button"
              className="excal-client-share__button excal-client-share__button--primary"
              disabled={isBusy}
              onClick={() => {
                void runAction(createAction, () => onCreateLink(kind));
              }}
            >
              {busyAction === createAction ? "Creating…" : "Create link"}
            </button>
          ) : null}
          {row.active && row.token ? (
            <button
              type="button"
              className="excal-client-share__button"
              disabled={isBusy}
              onClick={() => {
                void handleCopy(
                  buildShareUrl(getOrigin(), roomId, row.token)
                );
              }}
            >
              Copy link
            </button>
          ) : null}
          {row.active ? (
            <button
              type="button"
              className="excal-client-share__button"
              disabled={isBusy}
              onClick={() => {
                setError(null);
                setConfirmingLinkOnly(false);
                setConfirmingResetKind(kind);
              }}
            >
              Reset link
            </button>
          ) : null}
          {row.active ? (
            <button
              type="button"
              className="excal-client-share__button excal-client-share__button--danger"
              disabled={isBusy}
              onClick={() => {
                setConfirmingResetKind(null);
                void runAction(revokeAction, () => onRevokeLink(kind));
              }}
            >
              {busyAction === revokeAction ? "Turning off…" : "Turn off"}
            </button>
          ) : null}
        </div>
        {confirmingResetKind === kind ? (
          <div className="excal-client-share__confirm">
            <p className="excal-client-share__confirm-text">
              {RESET_LINK_CONFIRM_TEXT}
            </p>
            <div className="excal-client-share__actions">
              <button
                ref={resetConfirmRef}
                type="button"
                className="excal-client-share__button excal-client-share__button--danger"
                disabled={isBusy}
                onClick={() => {
                  setConfirmingResetKind(null);
                  void runAction(rotateAction, () => onRotateLink(kind));
                }}
              >
                {busyAction === rotateAction ? "Resetting…" : "Reset link"}
              </button>
              <button
                type="button"
                className="excal-client-share__button"
                disabled={isBusy}
                onClick={() => setConfirmingResetKind(null)}
              >
                Cancel
              </button>
            </div>
          </div>
        ) : null}
      </div>
    );
  };

  return (
    <div className="excal-client-share" ref={containerRef}>
      <button
        ref={chipRef}
        type="button"
        className="excal-client-share__chip"
        aria-label={chipLabel}
        title={chipLabel}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? dialogId : undefined}
        onClick={() => (open ? closeDialog(false) : openDialog())}
      >
        <LinkIcon />
        <span className="excal-client-share__chip-label">Share</span>
      </button>

      {open ? (
        <div
          ref={dialogRef}
          id={dialogId}
          className="excal-client-share__popover"
          role="dialog"
          aria-labelledby={titleId}
          aria-describedby={descriptionId}
          aria-busy={isBusy ? "true" : undefined}
          tabIndex={-1}
        >
          <h2 id={titleId} className="excal-client-share__title">
            Share room
          </h2>

          {mode === "loading" ? (
            <>
              <p id={descriptionId} className="excal-client-share__description">
                {access.ready
                  ? "Loading sharing settings…"
                  : "Connecting to the room…"}
              </p>
              {access.ready && linksLoadError ? (
                <>
                  <p
                    id={errorId}
                    className="excal-client-share__error"
                    role="alert"
                  >
                    {linksLoadError}
                  </p>
                  <div className="excal-client-share__actions">
                    <button
                      type="button"
                      className="excal-client-share__button"
                      disabled={linksLoading}
                      onClick={() => onRefreshLinks()}
                    >
                      {linksLoading ? "Loading…" : "Try again"}
                    </button>
                  </div>
                </>
              ) : null}
            </>
          ) : null}

          {mode === "member" ? (
            <>
              <p id={descriptionId} className="excal-client-share__description">
                {memberLine}
              </p>
              {error ? (
                <p
                  id={errorId}
                  className="excal-client-share__error"
                  role="alert"
                >
                  {error}
                </p>
              ) : null}
              <div className="excal-client-share__actions">
                <button
                  type="button"
                  className="excal-client-share__button excal-client-share__button--primary"
                  onClick={() => {
                    void handleCopy(memberUrl);
                  }}
                >
                  Copy link
                </button>
              </div>
              {renderManualCopy()}
            </>
          ) : null}

          {mode === "manager" && linksState && viewAccess !== null ? (
            <>
              <p id={descriptionId} className="excal-client-share__description">
                Choose who can open this room and what each link lets people
                do.
              </p>

              {error ? (
                <p
                  id={errorId}
                  className="excal-client-share__error"
                  role="alert"
                >
                  {error}
                </p>
              ) : null}

              {linksLoadError ? (
                <p className="excal-client-share__hint" role="status">
                  {linksLoadError}
                </p>
              ) : null}

              <fieldset
                className="excal-client-share__fieldset"
                disabled={isBusy}
              >
                <legend className="excal-client-share__label">
                  Who can open this room
                </legend>
                <div className="excal-client-share__options">
                  {VIEW_ACCESS_OPTIONS.map((option) => {
                    const selected = viewAccess === option.value;
                    return (
                      <label
                        key={option.value}
                        className={`excal-client-share__option${
                          selected ? " excal-client-share__option--selected" : ""
                        }`}
                      >
                        <input
                          type="radio"
                          name={`${baseId}-access`}
                          value={option.value}
                          checked={selected}
                          onChange={() => {
                            if (option.value === viewAccess) {
                              return;
                            }
                            setError(null);
                            setConfirmingResetKind(null);
                            setManualCopyUrl(null);
                            if (option.value === "link") {
                              setConfirmingLinkOnly(true);
                              return;
                            }
                            setConfirmingLinkOnly(false);
                            void runAction(`access:${option.value}`, () =>
                              onSetViewAccess(option.value)
                            );
                          }}
                        />
                        <span>{option.label}</span>
                      </label>
                    );
                  })}
                </div>
              </fieldset>

              {confirmingLinkOnly ? (
                <div className="excal-client-share__confirm">
                  <p className="excal-client-share__confirm-text">
                    {LINK_ONLY_CONFIRM_TEXT}
                  </p>
                  <div className="excal-client-share__actions">
                    <button
                      ref={linkOnlyConfirmRef}
                      type="button"
                      className="excal-client-share__button excal-client-share__button--danger"
                      disabled={isBusy}
                      onClick={() => {
                        void handleSetAccess("link");
                      }}
                    >
                      {busyAction === "access:link"
                        ? "Turning on…"
                        : "Turn on link-only"}
                    </button>
                    <button
                      type="button"
                      className="excal-client-share__button"
                      disabled={isBusy}
                      onClick={() => setConfirmingLinkOnly(false)}
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              ) : null}

              <p className="excal-client-share__note">
                {describeRoomAccessNote(access.protected)}
              </p>

              <div className="excal-client-share__links">
                {renderLinkRow("view")}
                {renderLinkRow("edit")}
              </div>

              {renderManualCopy()}
            </>
          ) : null}
        </div>
      ) : null}
    </div>
  );
};

export default ShareDialog;
