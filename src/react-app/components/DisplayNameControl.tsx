import { useCallback, useEffect, useId, useRef, useState } from "react";
import type { FormEvent } from "react";
import { Link } from "@tanstack/react-router";
import { LayoutDashboard, LogIn, LogOut, UserRound } from "lucide-react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { useAccount } from "../account-context";
import { mapAccountErrorMessage } from "../account-ui";
import {
  getGuestDisplayName,
  setDisplayName,
  validateDisplayName,
} from "../presence";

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
 * a small popover for setting or clearing it. Available to viewers too.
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
  const titleId = `${baseId}-title`;
  const descriptionId = `${baseId}-description`;
  const inputId = `${baseId}-input`;
  const hintId = `${baseId}-hint`;
  const errorId = `${baseId}-error`;

  const dialogRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const skipReturnFocusRef = useRef(false);

  const busy = saving || signingOut;

  const resetTransient = useCallback(() => {
    setDraft("");
    setError(null);
  }, []);

  const closeDialog = useCallback(
    (returnFocus = true) => {
      if (!returnFocus) {
        skipReturnFocusRef.current = true;
      }
      setOpen(false);
      resetTransient();
    },
    [resetTransient]
  );

  const handleOpenChange = useCallback(
    (next: boolean) => {
      if (next) {
        setDraft(customName ?? "");
        setError(null);
        setOpen(true);
        return;
      }
      closeDialog();
    },
    [closeDialog, customName]
  );

  // Escape closes the popover; capture listeners prevent Excalidraw shortcuts
  // from handling Escape while it is open.
  const onDialogKeyDown = useCallback(
    (event: KeyboardEvent) => {
      if (event.key !== "Escape") {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
      closeDialog();
    },
    [closeDialog]
  );

  useEffect(() => {
    if (!open) {
      return;
    }
    document.addEventListener("keydown", onDialogKeyDown, true);
    return () => document.removeEventListener("keydown", onDialogKeyDown, true);
  }, [open, onDialogKeyDown]);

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
    <Popover open={open} onOpenChange={handleOpenChange}>
      <Tooltip>
        <TooltipTrigger asChild>
          <PopoverTrigger asChild>
            <Button
              type="button"
              variant="outline"
              size="sm"
              data-display-name-state={customName ? "custom" : "guest"}
              data-account-state={signedIn ? "signed-in" : undefined}
              aria-label={chipLabel}
              className={cn(
                "pointer-events-auto h-6 max-w-[180px] min-w-0 shrink touch-manipulation gap-1.5 rounded-full border-border/80 bg-popover/90 px-2.5 text-xs font-medium text-popover-foreground shadow-sm backdrop-blur-md motion-reduce:transition-none has-[>svg]:px-2.5",
                "max-[1080px]:h-5 max-[1080px]:max-w-[120px] max-[1080px]:gap-1 max-[1080px]:px-2 max-[1080px]:has-[>svg]:px-2 max-[1080px]:text-[11px]",
                "max-[480px]:max-w-[84px] max-[480px]:px-1.5 max-[480px]:has-[>svg]:px-1.5 max-[481px]:max-w-[84px] max-[481px]:px-1.5 max-[481px]:has-[>svg]:px-1.5",
                customName ? "border-primary/40" : ""
              )}
            >
              <UserRound
                className="size-3.5 shrink-0 max-[1080px]:size-3"
                aria-hidden="true"
              />
              <span className="block min-w-0 truncate">{chipText}</span>
            </Button>
          </PopoverTrigger>
        </TooltipTrigger>
        <TooltipContent>{chipTitle}</TooltipContent>
      </Tooltip>
      <PopoverContent
        ref={dialogRef}
        align="start"
        side="bottom"
        sideOffset={36}
        collisionPadding={8}
        role="dialog"
        aria-labelledby={titleId}
        aria-describedby={descriptionId}
        tabIndex={-1}
        className="max-h-[calc(100dvh-6rem)] w-[300px] max-w-[calc(100vw-2rem)] cursor-default gap-3 overflow-y-auto overscroll-contain rounded-lg border bg-popover p-4 text-popover-foreground shadow-lg motion-reduce:animate-none max-[1080px]:mt-3.5 max-[1080px]:max-h-[calc(100dvh-250px)]"
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          const input = inputRef.current;
          if (input) {
            input.focus();
            input.select();
          } else {
            dialogRef.current?.focus();
          }
        }}
        onCloseAutoFocus={(event) => {
          if (skipReturnFocusRef.current) {
            skipReturnFocusRef.current = false;
            event.preventDefault();
          }
        }}
      >
        <div className="flex flex-col gap-1">
          <h2 id={titleId} className="text-sm leading-none font-semibold">
            Display name
          </h2>
          <p
            id={descriptionId}
            className="text-xs leading-relaxed text-muted-foreground"
          >
            Shown next to your cursor to others in this room
            {signedIn ? ", and saved to your account." : "."}
          </p>
        </div>
        <form
          className="flex flex-col gap-2"
          onSubmit={handleSubmit}
          noValidate
        >
          <Label
            className="text-xs font-medium text-foreground"
            htmlFor={inputId}
          >
            Your name
          </Label>
          <Input
            ref={inputRef}
            id={inputId}
            className="h-10 text-base md:text-base"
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
          <p
            id={hintId}
            className="text-xs leading-relaxed text-muted-foreground"
          >
            Leave blank to use your guest name ({guestName}).
          </p>
          {error ? (
            <Alert
              variant="destructive"
              id={errorId}
              className="grid grid-cols-1 rounded-lg border-destructive/30 bg-destructive/10 px-3 py-2 text-xs font-medium"
            >
              {error}
            </Alert>
          ) : null}
          <div className="flex flex-wrap gap-2 pt-1">
            <Button
              type="submit"
              className="h-10 px-3 sm:h-9"
              disabled={busy}
            >
              {saving ? "Saving…" : "Save"}
            </Button>
            {customName !== null ? (
              <Button
                type="button"
                variant="outline"
                className="h-10 px-3 sm:h-9"
                onClick={handleClear}
                disabled={busy}
              >
                Clear name
              </Button>
            ) : null}
            <Button
              type="button"
              variant="outline"
              className="h-10 px-3 sm:h-9"
              onClick={() => closeDialog()}
              disabled={busy}
            >
              Cancel
            </Button>
          </div>
        </form>

        {accountUser ? (
          <div className="flex flex-col gap-2 border-t pt-3">
            <p className="text-xs leading-relaxed text-muted-foreground wrap-anywhere">
              Signed in as{" "}
              <strong className="font-semibold text-foreground">
                {accountUser.email}
              </strong>
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <Button
                asChild
                variant="outline"
                size="sm"
                className="h-10 sm:h-9"
              >
                <Link
                  to="/dashboard"
                  onClick={() => closeDialog(false)}
                >
                  <LayoutDashboard className="size-3.5" aria-hidden="true" />
                  Dashboard
                </Link>
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-10 border-destructive/30 text-destructive hover:bg-destructive/10 hover:text-destructive sm:h-9 dark:border-destructive/40"
                onClick={() => {
                  void handleSignOut();
                }}
                disabled={busy}
              >
                <LogOut className="size-3.5" aria-hidden="true" />
                {signingOut ? "Signing out…" : "Sign out"}
              </Button>
            </div>
          </div>
        ) : showSignIn ? (
          <div className="flex flex-col gap-2 border-t pt-3">
            <p className="text-xs leading-relaxed text-muted-foreground wrap-anywhere">
              Sign in to keep your rooms and display name across devices.
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <Button asChild size="sm" className="h-10 sm:h-9">
                <Link
                  to="/login"
                  search={{ next: signInNext ?? "/" }}
                  onClick={() => closeDialog(false)}
                >
                  <LogIn className="size-3.5" aria-hidden="true" />
                  Sign in
                </Link>
              </Button>
            </div>
          </div>
        ) : null}
      </PopoverContent>
    </Popover>
  );
};

export default DisplayNameControl;
