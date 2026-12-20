import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { Copy, Link2, Link2Off, Plus, RefreshCw } from "lucide-react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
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

const getOrigin = (): string =>
  typeof window !== "undefined" ? window.location.origin : "";

const LINK_LABELS: Record<ShareLinkKind, string> = {
  view: "View link",
  edit: "Edit link",
};

const ERROR_ALERT_CLASS =
  "grid grid-cols-1 rounded-lg border-destructive/30 bg-destructive/10 px-3 py-2 text-xs font-medium wrap-anywhere";

const CONFIRM_CLASS =
  "flex flex-col gap-2 rounded-lg border border-destructive/30 bg-destructive/10 p-3";

const DESTRUCTIVE_OUTLINE_CLASS =
  "border-destructive/30 text-destructive hover:bg-destructive/10 hover:text-destructive dark:border-destructive/40";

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

  const dialogRef = useRef<HTMLDivElement | null>(null);
  const manualInputRef = useRef<HTMLInputElement | null>(null);
  const linkOnlyConfirmRef = useRef<HTMLButtonElement | null>(null);
  const resetConfirmRef = useRef<HTMLButtonElement | null>(null);
  const mountedRef = useRef(true);

  const baseId = useId();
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

  const closeDialog = useCallback(() => {
    setOpen(false);
    resetTransient();
  }, [resetTransient]);

  const openDialog = useCallback(() => {
    resetTransient();
    setOpen(true);
    onRefreshLinks();
  }, [onRefreshLinks, resetTransient]);

  const handleOpenChange = useCallback(
    (next: boolean) => {
      if (next) {
        openDialog();
        return;
      }
      closeDialog();
    },
    [closeDialog, openDialog]
  );

  // Escape closes the dialog; capture listeners prevent Excalidraw shortcuts
  // from handling the Escape key.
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
    document.addEventListener("keydown", handleKeyDown, true);
    return () => {
      document.removeEventListener("keydown", handleKeyDown, true);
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

  const handleAccessChange = (next: ViewAccess) => {
    if (next === viewAccess) {
      setConfirmingLinkOnly(false);
      return;
    }
    setError(null);
    setConfirmingResetKind(null);
    setManualCopyUrl(null);
    if (next === "link") {
      setConfirmingLinkOnly(true);
      return;
    }
    setConfirmingLinkOnly(false);
    void runAction(`access:${next}`, () => onSetViewAccess(next));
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
      <div className="mt-3 flex flex-col gap-1.5">
        <p className="text-xs leading-relaxed text-muted-foreground wrap-anywhere">
          Couldn't copy the link automatically. Select the link below and copy
          it manually.
        </p>
        <Input
          ref={manualInputRef}
          id={manualInputId}
          className="h-10 text-base select-all md:text-base"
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
        className="min-w-0 rounded-lg border bg-muted/30 p-3"
        data-link-kind={kind}
      >
        <div className="mb-1 flex flex-wrap items-baseline justify-between gap-1.5">
          <h3 className="text-[13px] leading-tight font-semibold">
            {LINK_LABELS[kind]}
          </h3>
          <span
            className={cn(
              "text-[11px] leading-tight font-medium wrap-anywhere",
              row.active
                ? "text-emerald-700 dark:text-emerald-300"
                : "text-muted-foreground"
            )}
          >
            {row.statusLabel}
          </span>
        </div>
        <p className="mb-2 text-[11.5px] leading-snug text-muted-foreground wrap-anywhere">
          {roleText}
        </p>
        <div className="flex flex-wrap gap-1.5">
          {!row.active ? (
            <Button
              type="button"
              size="sm"
              className="h-10 sm:h-9"
              disabled={isBusy}
              onClick={() => {
                void runAction(createAction, () => onCreateLink(kind));
              }}
            >
              <Plus className="size-3.5" aria-hidden="true" />
              {busyAction === createAction ? "Creating…" : "Create link"}
            </Button>
          ) : null}
          {row.active && row.token ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-10 sm:h-9"
              disabled={isBusy}
              onClick={() => {
                void handleCopy(
                  buildShareUrl(getOrigin(), roomId, row.token)
                );
              }}
            >
              <Copy className="size-3.5" aria-hidden="true" />
              Copy link
            </Button>
          ) : null}
          {row.active ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-10 sm:h-9"
              disabled={isBusy}
              onClick={() => {
                setError(null);
                setConfirmingLinkOnly(false);
                setConfirmingResetKind(kind);
              }}
            >
              <RefreshCw className="size-3.5" aria-hidden="true" />
              Reset link
            </Button>
          ) : null}
          {row.active ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className={cn("h-10 sm:h-9", DESTRUCTIVE_OUTLINE_CLASS)}
              disabled={isBusy}
              onClick={() => {
                setConfirmingResetKind(null);
                void runAction(revokeAction, () => onRevokeLink(kind));
              }}
            >
              <Link2Off className="size-3.5" aria-hidden="true" />
              {busyAction === revokeAction ? "Turning off…" : "Turn off"}
            </Button>
          ) : null}
        </div>
        {confirmingResetKind === kind ? (
          <div className={cn(CONFIRM_CLASS, "mt-2.5")}>
            <p className="text-xs leading-relaxed font-medium text-destructive">
              {RESET_LINK_CONFIRM_TEXT}
            </p>
            <div className="flex flex-wrap gap-2">
              <Button
                ref={resetConfirmRef}
                type="button"
                variant="destructive"
                size="sm"
                className="h-10 sm:h-9"
                disabled={isBusy}
                onClick={() => {
                  setConfirmingResetKind(null);
                  void runAction(rotateAction, () => onRotateLink(kind));
                }}
              >
                {busyAction === rotateAction ? "Resetting…" : "Reset link"}
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-10 sm:h-9"
                disabled={isBusy}
                onClick={() => setConfirmingResetKind(null)}
              >
                Cancel
              </Button>
            </div>
          </div>
        ) : null}
      </div>
    );
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <Tooltip>
        <TooltipTrigger asChild>
          <DialogTrigger asChild>
            <Button
              type="button"
              variant="outline"
              size="sm"
              aria-label={chipLabel}
              className="pointer-events-auto h-6 touch-manipulation gap-1.5 rounded-full border-border/80 bg-popover/90 px-2.5 text-xs font-medium text-popover-foreground shadow-sm backdrop-blur-md motion-reduce:transition-none has-[>svg]:px-2.5 max-[1080px]:h-5 max-[1080px]:gap-1 max-[1080px]:px-2 max-[1080px]:has-[>svg]:px-2 max-[1080px]:text-[11px] max-[480px]:px-1.5 max-[480px]:has-[>svg]:px-1.5 max-[481px]:px-1.5 max-[481px]:has-[>svg]:px-1.5"
            >
              <Link2
                className="size-3.5 max-[1080px]:size-3"
                aria-hidden="true"
              />
              <span className="max-[480px]:hidden max-[481px]:hidden">Share</span>
            </Button>
          </DialogTrigger>
        </TooltipTrigger>
        <TooltipContent>{chipLabel}</TooltipContent>
      </Tooltip>
      <DialogContent
        ref={dialogRef}
        role="dialog"
        aria-busy={isBusy ? "true" : undefined}
        tabIndex={-1}
        className="max-h-[calc(100dvh-2rem)] overflow-y-auto overscroll-contain rounded-lg p-5 sm:max-w-[400px] sm:p-6"
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          if (manualCopyUrl !== null && manualInputRef.current) {
            manualInputRef.current.focus();
            manualInputRef.current.select();
            return;
          }
          dialogRef.current?.focus();
        }}
      >
        <DialogHeader className="gap-1.5">
          <DialogTitle>Share room</DialogTitle>
          {mode === "loading" ? (
            <DialogDescription>
              {access.ready
                ? "Loading sharing settings…"
                : "Connecting to the room…"}
            </DialogDescription>
          ) : null}
          {mode === "member" ? (
            <DialogDescription>{memberLine}</DialogDescription>
          ) : null}
          {mode === "manager" ? (
            <DialogDescription>
              Choose who can open this room and what each link lets people do.
            </DialogDescription>
          ) : null}
        </DialogHeader>

        {mode === "loading" ? (
          <>
            {access.ready && linksLoadError ? (
              <>
                <Alert
                  variant="destructive"
                  id={errorId}
                  className={ERROR_ALERT_CLASS}
                >
                  {linksLoadError}
                </Alert>
                <div className="flex flex-wrap gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    className="h-10 sm:h-9"
                    disabled={linksLoading}
                    onClick={() => onRefreshLinks()}
                  >
                    {linksLoading ? "Loading…" : "Try again"}
                  </Button>
                </div>
              </>
            ) : null}
          </>
        ) : null}

        {mode === "member" ? (
          <>
            {error ? (
              <Alert
                variant="destructive"
                id={errorId}
                className={ERROR_ALERT_CLASS}
              >
                {error}
              </Alert>
            ) : null}
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                className="h-10 sm:h-9"
                onClick={() => {
                  void handleCopy(memberUrl);
                }}
              >
                <Copy className="size-3.5" aria-hidden="true" />
                Copy link
              </Button>
            </div>
            {renderManualCopy()}
          </>
        ) : null}

        {mode === "manager" && linksState && viewAccess !== null ? (
          <>
            {error ? (
              <Alert
                variant="destructive"
                id={errorId}
                className={ERROR_ALERT_CLASS}
              >
                {error}
              </Alert>
            ) : null}

            {linksLoadError ? (
              <p
                className="text-xs leading-relaxed text-muted-foreground wrap-anywhere"
                role="status"
              >
                {linksLoadError}
              </p>
            ) : null}

            <fieldset className="m-0 min-w-0 border-0 p-0" disabled={isBusy}>
              <legend className="mb-1.5 text-xs font-semibold text-foreground">
                Who can open this room
              </legend>
              <RadioGroup
                value={confirmingLinkOnly ? "link" : viewAccess}
                onValueChange={(value) =>
                  handleAccessChange(value as ViewAccess)
                }
                disabled={isBusy}
                className="flex flex-col gap-1.5"
              >
                {VIEW_ACCESS_OPTIONS.map((option) => {
                  const selected =
                    (confirmingLinkOnly ? "link" : viewAccess) ===
                    option.value;
                  const optionId = `${baseId}-access-${option.value}`;
                  return (
                    <Label
                      key={option.value}
                      htmlFor={optionId}
                      className={cn(
                        "flex min-h-9 cursor-pointer items-center gap-2.5 rounded-lg border px-3 py-2 text-xs leading-snug font-normal wrap-anywhere transition-colors motion-reduce:transition-none",
                        selected
                          ? "border-primary/60 bg-primary/10 text-foreground"
                          : "border-border bg-muted/30 text-muted-foreground hover:bg-accent/50"
                      )}
                    >
                      <RadioGroupItem
                        id={optionId}
                        value={option.value}
                        className="shrink-0"
                      />
                      <span>{option.label}</span>
                    </Label>
                  );
                })}
              </RadioGroup>
            </fieldset>

            {confirmingLinkOnly ? (
              <div className={CONFIRM_CLASS}>
                <p className="text-xs leading-relaxed font-medium text-destructive">
                  {LINK_ONLY_CONFIRM_TEXT}
                </p>
                <div className="flex flex-wrap gap-2">
                  <Button
                    ref={linkOnlyConfirmRef}
                    type="button"
                    variant="destructive"
                    size="sm"
                    className="h-10 sm:h-9"
                    disabled={isBusy}
                    onClick={() => {
                      void handleSetAccess("link");
                    }}
                  >
                    {busyAction === "access:link"
                      ? "Turning on…"
                      : "Turn on link-only"}
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="h-10 sm:h-9"
                    disabled={isBusy}
                    onClick={() => setConfirmingLinkOnly(false)}
                  >
                    Cancel
                  </Button>
                </div>
              </div>
            ) : null}

            <p className="text-xs leading-relaxed text-muted-foreground wrap-anywhere">
              {describeRoomAccessNote(access.protected)}
            </p>

            <div className="flex flex-col gap-2.5">
              {renderLinkRow("view")}
              {renderLinkRow("edit")}
            </div>

            {renderManualCopy()}
          </>
        ) : null}
      </DialogContent>
    </Dialog>
  );
};

export default ShareDialog;
