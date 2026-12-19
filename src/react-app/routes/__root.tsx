import { useEffect } from "react";
import {
  Link,
  Outlet,
  createRootRoute,
  type ErrorComponentProps,
} from "@tanstack/react-router";
import { TanStackRouterDevtools } from "@tanstack/react-router-devtools";
import AccountProvider from "../components/AccountProvider";
import "../components/client-feedback.css";

const RootNotFoundPage = () => (
  <main className="excal-route-page">
    <div className="excal-route-card">
      <h1 className="excal-route-card__title">Page not found</h1>
      <p className="excal-route-card__description">
        We couldn't find that page. Check the address, or start again from the
        home page.
      </p>
      <div className="excal-route-card__actions">
        <Link
          to="/"
          className="excal-route-card__action excal-route-card__action--primary"
        >
          Go home
        </Link>
      </div>
    </div>
  </main>
);

const RootErrorPage = ({ error }: ErrorComponentProps) => {
  useEffect(() => {
    console.error("Route error boundary caught an error", error);
  }, [error]);

  return (
    <main className="excal-route-page">
      <div className="excal-route-card" role="alert">
        <h1 className="excal-route-card__title">Something went wrong</h1>
        <p className="excal-route-card__description">
          This page hit an unexpected error. Reload to try again, or head back
          to the home page.
        </p>
        <div className="excal-route-card__actions">
          <button
            type="button"
            className="excal-route-card__action excal-route-card__action--primary"
            onClick={() => window.location.reload()}
          >
            Reload
          </button>
          <Link to="/" className="excal-route-card__action">
            Go home
          </Link>
        </div>
      </div>
    </main>
  );
};

const RootLayout = () => (
  <AccountProvider>
    <Outlet />
    {import.meta.env.DEV ? <TanStackRouterDevtools /> : null}
  </AccountProvider>
);

export const Route = createRootRoute({
  component: RootLayout,
  notFoundComponent: RootNotFoundPage,
  errorComponent: RootErrorPage,
});
