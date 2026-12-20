import { useEffect, useId, useState } from "react";
import { Link } from "@tanstack/react-router";
import { ChevronDown, LayoutDashboard, LogOut } from "lucide-react";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { useAccount } from "../account-context";
import { mapAccountErrorMessage } from "../account-ui";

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

  const identityId = `${useId()}-identity`;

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
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) {
          setSignOutError(null);
        }
      }}
    >
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="h-9 max-w-[230px] min-w-0 gap-2 rounded-full pr-2.5 pl-1.5 font-semibold max-sm:h-8 max-sm:max-w-[170px] max-sm:gap-1.5 max-sm:pr-2 max-sm:pl-1"
          aria-label={`Account menu for ${user.email}`}
          title={user.email}
        >
          <Avatar className="size-6 shrink-0 max-sm:size-5">
            <AvatarFallback className="bg-primary text-[11px] font-bold text-primary-foreground">
              {initial}
            </AvatarFallback>
          </Avatar>
          <span className="min-w-0 truncate text-xs sm:text-[13px]">
            {label}
          </span>
          <ChevronDown
            className="size-3.5 shrink-0 text-muted-foreground"
            aria-hidden="true"
          />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        sideOffset={8}
        collisionPadding={8}
        role="dialog"
        aria-label="Account"
        aria-describedby={identityId}
        tabIndex={-1}
        className="w-[250px] max-w-[calc(100vw-1.75rem)] gap-1 p-2.5 motion-reduce:animate-none"
      >
        <div
          id={identityId}
          className="flex min-w-0 flex-col gap-0.5 border-b px-2 pt-1 pb-3"
        >
          <p className="truncate text-sm font-semibold">
            {user.displayName ?? "Signed in"}
          </p>
          <p className="wrap-anywhere text-xs text-muted-foreground">
            {user.email}
          </p>
        </div>
        {signOutError ? (
          <p
            className="my-1 rounded-lg border border-destructive/30 bg-destructive/10 px-2.5 py-2 text-xs leading-relaxed font-medium text-destructive wrap-anywhere"
            role="alert"
          >
            {signOutError}
          </p>
        ) : null}
        <div className="flex flex-col gap-0.5 pt-1">
          {hideDashboardLink ? null : (
            <Button
              asChild
              variant="ghost"
              className="h-9 w-full justify-start gap-2 px-2.5 text-sm font-medium"
            >
              <Link to="/dashboard" onClick={() => setOpen(false)}>
                <LayoutDashboard className="size-4" aria-hidden="true" />
                Dashboard
              </Link>
            </Button>
          )}
          <Button
            type="button"
            variant="ghost"
            className="h-9 w-full justify-start gap-2 px-2.5 text-sm font-medium text-destructive hover:bg-destructive/10 hover:text-destructive"
            onClick={() => {
              void handleSignOut();
            }}
            disabled={signingOut}
          >
            <LogOut className="size-4" aria-hidden="true" />
            {signingOut ? "Signing out…" : "Sign out"}
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
};

export default AccountMenu;
