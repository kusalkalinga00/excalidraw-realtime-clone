import { useEffect } from "react";
import {
  Link,
  Outlet,
  createRootRoute,
  type ErrorComponentProps,
} from "@tanstack/react-router";
import { TanStackRouterDevtools } from "@tanstack/react-router-devtools";
import { Button } from "@/components/ui/button";
import { Toaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import AccountProvider from "../components/AccountProvider";
import RouteMessage from "../components/RouteMessage";
import "../components/client-feedback.css";

const RootNotFoundPage = () => (
  <RouteMessage
    title="Page not found"
    description="We couldn't find that page. Check the address, or start again from the home page."
  >
    <Button asChild>
      <Link to="/">Go home</Link>
    </Button>
  </RouteMessage>
);

const RootErrorPage = ({ error }: ErrorComponentProps) => {
  useEffect(() => {
    console.error("Route error boundary caught an error", error);
  }, [error]);

  return (
    <RouteMessage
      role="alert"
      title="Something went wrong"
      description="This page hit an unexpected error. Reload to try again, or head back to the home page."
    >
      <Button type="button" onClick={() => window.location.reload()}>
        Reload
      </Button>
      <Button asChild variant="outline">
        <Link to="/">Go home</Link>
      </Button>
    </RouteMessage>
  );
};

const RootLayout = () => (
  <TooltipProvider>
    <AccountProvider>
      <Outlet />
      {import.meta.env.DEV ? <TanStackRouterDevtools /> : null}
      <Toaster
        position="bottom-center"
        offset={{ bottom: 16 }}
        mobileOffset={{ bottom: 64 }}
      />
    </AccountProvider>
  </TooltipProvider>
);

export const Route = createRootRoute({
  component: RootLayout,
  notFoundComponent: RootNotFoundPage,
  errorComponent: RootErrorPage,
});
