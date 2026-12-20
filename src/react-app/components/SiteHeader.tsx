import type { ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { Button } from "@/components/ui/button";
import { useAccount } from "../account-context";
import AccountMenu from "./AccountMenu";
import BrandMark from "./BrandMark";
import ThemeSwitcher from "./ThemeSwitcher";

export const siteNavLinkClass =
  "rounded-full px-3 py-1.5 text-sm font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background focus-visible:outline-none";

export interface SiteHeaderProps {
  /** Optional nav links rendered in the centered navigation slot. */
  nav?: ReactNode;
  /** Accessible name for the navigation landmark when `nav` is provided. */
  navLabel?: string;
  /**
   * The landing page shows a Dashboard shortcut beside the account menu. The
   * dashboard is already there, so it keeps only its existing account menu.
   * The login page hides the redundant sign-in shortcut.
   */
  currentPage?: "home" | "dashboard" | "login";
}

const SiteHeader = ({
  nav,
  navLabel = "Landing page sections",
  currentPage = "home",
}: SiteHeaderProps) => {
  const account = useAccount();

  const controlsClassName = nav
    ? "ml-auto flex min-w-0 flex-wrap items-center justify-end gap-1.5 md:ml-0 sm:gap-2"
    : "ml-auto flex min-w-0 flex-wrap items-center justify-end gap-1.5 sm:gap-2";

  return (
    <header className="sticky top-0 z-40 border-b border-border/70 bg-background/85 backdrop-blur-md">
      <div className="mx-auto flex w-full max-w-6xl flex-wrap items-center gap-x-4 gap-y-2 px-4 py-2.5 sm:px-6 md:flex-nowrap md:py-3">
        <Link
          to="/"
          aria-label="Excalidraw Realtime home"
          className="flex shrink-0 items-center gap-2.5 rounded-xl focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background focus-visible:outline-none"
        >
          <BrandMark />
          <span className="hidden font-hand text-2xl leading-none tracking-tight min-[420px]:inline">
            Excalidraw Realtime
          </span>
        </Link>
        {nav ? (
          <nav
            aria-label={navLabel}
            className="order-3 flex w-full items-center justify-center gap-1 md:order-none md:w-auto md:flex-1 md:gap-2"
          >
            {nav}
          </nav>
        ) : null}
        <div className={controlsClassName}>
          <ThemeSwitcher />
          {account.enabled ? (
            account.status === "signed-in" ? (
              currentPage === "dashboard" ? (
                <AccountMenu hideDashboardLink />
              ) : (
                <div className="flex min-w-0 items-center gap-1.5">
                  <Button
                    asChild
                    variant="ghost"
                    size="sm"
                    className="h-9 rounded-full px-3.5 text-[13px] font-semibold"
                  >
                    <Link to="/dashboard">Dashboard</Link>
                  </Button>
                  <AccountMenu />
                </div>
              )
            ) : currentPage === "dashboard" || currentPage === "login" ? null : (
              <Button
                asChild
                variant="outline"
                size="sm"
                className="h-9 rounded-full px-3.5 text-[13px] font-semibold"
              >
                <Link to="/login" search={{ next: "/" }}>
                  Sign in
                </Link>
              </Button>
            )
          ) : null}
        </div>
      </div>
    </header>
  );
};

export default SiteHeader;
