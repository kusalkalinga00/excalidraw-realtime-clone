import { createFileRoute } from "@tanstack/react-router";
import LoginPage from "../components/LoginPage";
import { sanitizeNextPath } from "../account-ui";

export interface LoginSearch {
  next?: string;
  error?: string;
}

export const Route = createFileRoute("/login")({
  validateSearch: (search: Record<string, unknown>): LoginSearch => ({
    ...(typeof search.next === "string" ? { next: search.next } : {}),
    ...(typeof search.error === "string" ? { error: search.error } : {}),
  }),
  component: LoginRoute,
});

function LoginRoute() {
  const search = Route.useSearch();
  return (
    <LoginPage
      next={sanitizeNextPath(search.next)}
      linkExpired={search.error === "link_expired"}
    />
  );
}
