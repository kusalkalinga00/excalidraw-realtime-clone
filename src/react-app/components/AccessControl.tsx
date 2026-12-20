import { useCallback, useEffect, useId, useRef, useState } from "react";
import type { FormEvent } from "react";
import { Lock, LockOpen } from "lucide-react";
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
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import {
  getAccessMode,
  validateNewPassphraseInput,
  validateUnlockPassphraseInput,
  type RoomAccessState,
} from "../room-access";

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

const ERROR_ALERT_CLASS =
  "grid grid-cols-1 rounded-lg border-destructive/30 bg-destructive/10 px-3 py-2 text-xs font-medium wrap-anywhere";

const CONFIRM_CLASS =
  "flex flex-col gap-2 rounded-lg border border-destructive/30 bg-destructive/10 p-3";

const DESTRUCTIVE_OUTLINE_CLASS =
  "border-destructive/30 text-destructive hover:bg-destructive/10 hover:text-destructive dark:border-destructive/40";

/**
 * Interactive room access chip + dialog. Sits beside the passive connection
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

  const inputRef = useRef<HTMLInputElement | null>(null);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const confirmButtonRef = useRef<HTMLButtonElement | null>(null);
  const mountedRef = useRef(true);
  const busyRef = useRef<BusyAction>(busy);
  const errorRef = useRef<string | null>(error);
  busyRef.current = busy;
  errorRef.current = error;

  const baseId = useId();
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

  const closeDialog = useCallback(() => {
    setOpen(false);
    resetTransient();
  }, [resetTransient]);

  const openDialog = useCallback(() => {
    resetTransient();
    setOpen(true);
  }, [resetTransient]);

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
  const modeChipClass =
    mode === "viewer"
      ? "border-amber-500/40 bg-amber-500/10 text-amber-800 hover:bg-amber-500/15 hover:text-amber-900 dark:text-amber-200 dark:hover:bg-amber-500/20 dark:hover:text-amber-100"
      : mode === "editor-locked"
        ? "border-emerald-500/35 bg-emerald-500/10 text-emerald-800 hover:bg-emerald-500/15 hover:text-emerald-900 dark:text-emerald-200 dark:hover:bg-emerald-500/20 dark:hover:text-emerald-100"
        : "";
  const lockIconClass =
    mode === "viewer"
      ? "text-amber-600 dark:text-amber-300"
      : mode === "editor-locked"
        ? "text-emerald-600 dark:text-emerald-300"
        : "";

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <Tooltip>
        <TooltipTrigger asChild>
          <DialogTrigger asChild>
            <Button
              type="button"
              variant="outline"
              size="sm"
              data-access-state={mode}
              aria-label={chipLabel}
              className={cn(
                "pointer-events-auto h-6 touch-manipulation gap-1.5 rounded-full border-border/80 bg-popover/90 px-2.5 text-xs font-medium text-popover-foreground shadow-sm backdrop-blur-md motion-reduce:transition-none has-[>svg]:px-2.5",
                "max-[1080px]:h-5 max-[1080px]:gap-1 max-[1080px]:px-2 max-[1080px]:has-[>svg]:px-2 max-[1080px]:text-[11px] max-[480px]:px-1.5 max-[480px]:has-[>svg]:px-1.5 max-[481px]:px-1.5 max-[481px]:has-[>svg]:px-1.5",
                modeChipClass
              )}
            >
              {mode === "editor-open" ? (
                <LockOpen
                  className={cn(
                    "size-3.5 max-[1080px]:size-3",
                    lockIconClass
                  )}
                  aria-hidden="true"
                />
              ) : (
                <Lock
                  className={cn(
                    "size-3.5 max-[1080px]:size-3",
                    lockIconClass
                  )}
                  aria-hidden="true"
                />
              )}
              <span>{chipText}</span>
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
        className="max-h-[calc(100dvh-2rem)] overflow-y-auto overscroll-contain rounded-lg p-5 sm:max-w-[380px] sm:p-6"
        onOpenAutoFocus={(event) => {
          event.preventDefault();
        }}
      >
        <DialogHeader className="gap-1.5">
          <DialogTitle>
            {showUnlock
              ? "View only"
              : showLocked
                ? "Editing is protected"
                : "Room is open to edit"}
          </DialogTitle>
          <DialogDescription>
            {showUnlock
              ? "Share the room link for viewing. Send the passphrase separately to let someone edit."
              : showLocked
                ? "Anyone with the link can view and download. Share the passphrase separately to let others edit."
                : "Anyone with the link can edit. Set a passphrase to require it for editing; people with the link can still view and download."}
          </DialogDescription>
        </DialogHeader>

        {showUnlock || showSet || (showLocked && !confirmingRemove) ? (
          <form
            className="flex flex-col gap-2"
            onSubmit={showUnlock ? handleUnlock : handleSet}
            noValidate
          >
            <Label className="text-xs font-medium" htmlFor={inputId}>
              {showUnlock ? "Room passphrase" : "New passphrase"}
            </Label>
            <div className="relative flex items-center">
              <Input
                ref={inputRef}
                id={inputId}
                className="h-10 pr-16 text-base md:text-base"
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
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="absolute top-1/2 right-1 h-7 -translate-y-1/2 px-2 text-xs font-semibold"
                aria-label={
                  showPassphrase ? "Hide passphrase" : "Show passphrase"
                }
                aria-pressed={showPassphrase}
                disabled={isBusy}
                onClick={() => setShowPassphrase((current) => !current)}
              >
                {showPassphrase ? "Hide" : "Show"}
              </Button>
            </div>
            <p
              id={inputHintId}
              className="text-xs leading-relaxed text-muted-foreground"
            >
              {showUnlock
                ? "Enter the passphrase shared with you."
                : "8–128 characters. Share it separately from the room link."}
            </p>

            {error ? (
              <Alert
                variant="destructive"
                id={errorId}
                className={ERROR_ALERT_CLASS}
              >
                {error}
              </Alert>
            ) : null}

            <div className="flex flex-wrap gap-2 pt-1">
              <Button
                type="submit"
                className="h-10 sm:h-9"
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
              </Button>
              <Button
                type="button"
                variant="outline"
                className="h-10 sm:h-9"
                disabled={isBusy}
                onClick={() => closeDialog()}
              >
                Cancel
              </Button>
            </div>
          </form>
        ) : null}

        {showLocked && !confirmingRemove ? (
          <div className="mt-3 border-t pt-3">
            <Button
              type="button"
              variant="outline"
              size="sm"
              className={cn("h-10 sm:h-9", DESTRUCTIVE_OUTLINE_CLASS)}
              disabled={isBusy}
              onClick={() => {
                setError(null);
                setConfirmingRemove(true);
              }}
            >
              Remove passphrase
            </Button>
          </div>
        ) : null}

        {showLocked && confirmingRemove ? (
          <div className={CONFIRM_CLASS}>
            <p className="text-xs leading-relaxed font-medium text-destructive">
              Remove the passphrase? Anyone with the link will be able to edit.
            </p>
            {error ? (
              <Alert
                variant="destructive"
                className={ERROR_ALERT_CLASS}
              >
                {error}
              </Alert>
            ) : null}
            <div className="flex flex-wrap gap-2">
              <Button
                ref={confirmButtonRef}
                type="button"
                variant="destructive"
                size="sm"
                className="h-10 sm:h-9"
                disabled={isBusy}
                onClick={() => {
                  void handleRemove();
                }}
              >
                {busy === "remove" ? "Removing…" : "Remove passphrase"}
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-10 sm:h-9"
                disabled={isBusy}
                onClick={() => {
                  setConfirmingRemove(false);
                  setError(null);
                }}
              >
                Cancel
              </Button>
            </div>
          </div>
        ) : null}
      </DialogContent>
    </Dialog>
  );
};

export default AccessControl;
