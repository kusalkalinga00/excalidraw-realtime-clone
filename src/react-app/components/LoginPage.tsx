import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { useAccount } from "../account-context";
import { AccountApiError, requestMagicLink } from "../account-api";
import {
  isSafeDevLink,
  mapMagicLinkError,
  remainingRetrySeconds,
  validateEmailInput,
} from "../account-ui";
import BrandMark from "./BrandMark";
import "./home.css";
import "./account.css";

export interface LoginPageProps {
  /** Sanitized same-origin path to continue to after sign-in. */
  next: string;
  /** True when `/login?error=link_expired` was reached. */
  linkExpired?: boolean;
}

const LoginPage = ({ next, linkExpired = false }: LoginPageProps) => {
  const navigate = useNavigate();
  const { enabled, status, refresh } = useAccount();

  const emailId = useId();
  const errorId = useId();

  const [email, setEmail] = useState("");
  const [emailError, setEmailError] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [devLink, setDevLink] = useState<string | null>(null);
  const [rateLimitDeadline, setRateLimitDeadline] = useState<number | null>(
    null
  );
  const [now, setNow] = useState(() => Date.now());

  const inputRef = useRef<HTMLInputElement | null>(null);
  const aliveRef = useRef(true);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
    };
  }, []);

  useEffect(() => {
    document.title = "Sign in · Excalidraw Realtime";
  }, []);

  const rateRemaining =
    rateLimitDeadline !== null
      ? remainingRetrySeconds(rateLimitDeadline, now)
      : 0;

  useEffect(() => {
    if (rateLimitDeadline === null) {
      return;
    }
    const timer = window.setInterval(() => setNow(Date.now()), 250);
    return () => window.clearInterval(timer);
  }, [rateLimitDeadline]);

  useEffect(() => {
    if (rateLimitDeadline === null || rateRemaining > 0) {
      return;
    }
    setRateLimitDeadline(null);
    setSubmitError(null);
  }, [rateLimitDeadline, rateRemaining]);

  const redirectSignedIn = useCallback(() => {
    if (next === "/dashboard") {
      navigate({ to: "/dashboard", replace: true });
      return;
    }
    window.location.replace(next);
  }, [navigate, next]);

  // Already signed in: skip the form and continue to `next` (default dashboard).
  useEffect(() => {
    if (enabled && status === "signed-in") {
      redirectSignedIn();
    }
  }, [enabled, status, redirectSignedIn]);

  useEffect(() => {
    if (sentTo === null && enabled && status === "signed-out") {
      inputRef.current?.focus();
    }
  }, [sentTo, enabled, status]);

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (submitting || rateRemaining > 0) {
      return;
    }
    const validation = validateEmailInput(email);
    if (!validation.ok) {
      setEmailError(validation.error);
      setSubmitError(null);
      inputRef.current?.focus();
      return;
    }
    setEmailError(null);
    setSubmitError(null);
    setSubmitting(true);
    try {
      const result = await requestMagicLink(validation.email, next);
      if (!aliveRef.current) {
        return;
      }
      setSentTo(validation.email);
      setDevLink(isSafeDevLink(result.devLink) ? result.devLink : null);
    } catch (error) {
      if (!aliveRef.current) {
        return;
      }
      const info = mapMagicLinkError(error);
      setSubmitError(info.message);
      if (info.retryAfterSeconds !== null) {
        setNow(Date.now());
        setRateLimitDeadline(Date.now() + info.retryAfterSeconds * 1000);
      }
      if (
        error instanceof AccountApiError &&
        error.code === "ACCOUNTS_DISABLED"
      ) {
        void refresh();
      }
    } finally {
      if (aliveRef.current) {
        setSubmitting(false);
      }
    }
  };

  const handleUseDifferentEmail = () => {
    setSentTo(null);
    setDevLink(null);
    setSubmitError(null);
    setRateLimitDeadline(null);
  };

  const rateLimitedMessage =
    rateRemaining > 0
      ? `Too many sign-in attempts. Try again in ${rateRemaining}s.`
      : submitError;

  return (
    <main className="home-page">
      <div className="account-auth-shell">
        <header className="home-topbar">
          <Link to="/" className="account-brand-link">
            <BrandMark />
            <span className="home-brand-name">Realtime whiteboard</span>
          </Link>
        </header>

        {status === "loading" ? (
          <section
            className="home-panel account-auth-card"
            aria-busy="true"
            aria-label="Checking your session"
          >
            <p className="account-inline-hint">Checking your session…</p>
          </section>
        ) : !enabled ? (
          <section
            className="home-panel account-auth-card"
            aria-labelledby="login-disabled-title"
          >
            <h1 id="login-disabled-title" className="account-auth-title">
              Accounts aren&apos;t enabled on this server
            </h1>
            <p className="account-auth-copy">
              This server is running in anonymous mode. You can still create
              and join rooms without an account.
            </p>
            <div className="account-actions-row">
              <Link to="/" className="home-button home-button--primary">
                Go to home
              </Link>
            </div>
          </section>
        ) : status === "signed-in" ? (
          <section
            className="home-panel account-auth-card"
            aria-busy="true"
            aria-label="Redirecting"
          >
            <p className="account-inline-hint">Taking you to your rooms…</p>
          </section>
        ) : sentTo !== null ? (
          <section
            className="home-panel account-auth-card"
            aria-labelledby="login-sent-title"
          >
            <h1 id="login-sent-title" className="account-auth-title">
              Check your email
            </h1>
            <p className="account-auth-copy" role="status">
              Check your email — we sent a sign-in link to{" "}
              <strong>{sentTo}</strong>.
            </p>
            <p className="account-inline-hint">
              The link expires in 15 minutes and can only be used once.
            </p>
            {devLink ? (
              <p className="account-devlink">
                Dev server:{" "}
                <a href={devLink}>Open sign-in link</a>
              </p>
            ) : null}
            <div className="account-actions-row">
              <button
                type="button"
                className="home-button home-button--secondary"
                onClick={handleUseDifferentEmail}
              >
                Use a different email
              </button>
            </div>
            <Link to="/" className="account-back-link">
              <span aria-hidden="true">←</span> Back to home
            </Link>
          </section>
        ) : (
          <section
            className="home-panel account-auth-card"
            aria-labelledby="login-title"
          >
            <div>
              <h1 id="login-title" className="account-auth-title">
                Sign in
              </h1>
              <p className="account-auth-copy">
                Enter your email and we&apos;ll send you a magic link. No
                password needed.
              </p>
            </div>

            {linkExpired ? (
              <p className="home-error" role="alert">
                That sign-in link has expired or was already used. Request a
                new one below.
              </p>
            ) : null}

            <form className="account-form" onSubmit={handleSubmit} noValidate>
              <label className="account-field-label" htmlFor={emailId}>
                Email
              </label>
              <input
                ref={inputRef}
                id={emailId}
                className="home-input"
                type="email"
                name="email"
                value={email}
                onChange={(event) => {
                  setEmail(event.target.value);
                  if (emailError) {
                    setEmailError(null);
                  }
                  if (submitError) {
                    setSubmitError(null);
                  }
                }}
                placeholder="you@example.com"
                autoComplete="email"
                inputMode="email"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                disabled={submitting}
                aria-invalid={emailError ? true : undefined}
                aria-describedby={emailError ? errorId : undefined}
              />
              {emailError ? (
                <p id={errorId} className="home-error" role="alert">
                  {emailError}
                </p>
              ) : null}
              {rateLimitedMessage ? (
                <p className="home-error" role="alert">
                  {rateLimitedMessage}
                </p>
              ) : null}
              <button
                type="submit"
                className="home-button home-button--primary account-button--block"
                disabled={submitting || rateRemaining > 0}
                aria-busy={submitting || undefined}
              >
                {submitting
                  ? "Sending…"
                  : rateRemaining > 0
                    ? `Try again in ${rateRemaining}s`
                    : "Send sign-in link"}
              </button>
            </form>

            <Link to="/" className="account-back-link">
              <span aria-hidden="true">←</span> Back to home
            </Link>
          </section>
        )}
      </div>
    </main>
  );
};

export default LoginPage;
