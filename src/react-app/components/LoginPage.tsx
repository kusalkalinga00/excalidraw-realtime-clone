import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { useAccount } from "../account-context";
import { AccountApiError, requestMagicLink } from "../account-api";
import {
  isSafeDevLink,
  loginErrorMessage,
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
  /** `?error=` value from the login URL (link_expired, google_failed, google_cancelled). */
  error?: string | null;
}

const GoogleMark = () => (
  <svg
    className="account-google-mark"
    viewBox="0 0 48 48"
    width="20"
    height="20"
    aria-hidden="true"
    focusable="false"
  >
    <path
      fill="#EA4335"
      d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"
    />
    <path
      fill="#4285F4"
      d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"
    />
    <path
      fill="#FBBC05"
      d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"
    />
    <path
      fill="#34A853"
      d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"
    />
  </svg>
);

const LoginPage = ({ next, error = null }: LoginPageProps) => {
  const navigate = useNavigate();
  const { enabled, status, signIn, refresh } = useAccount();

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

  const alertMessage = loginErrorMessage(error);
  const showGoogle = signIn.google;
  const showMagicLink = signIn.magicLink;
  const showDivider = showGoogle && showMagicLink;
  const unconfigured = !showGoogle && !showMagicLink;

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
    if (
      sentTo === null &&
      enabled &&
      status === "signed-out" &&
      signIn.magicLink
    ) {
      inputRef.current?.focus();
    }
  }, [sentTo, enabled, status, signIn.magicLink]);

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
        ) : unconfigured ? (
          <section
            className="home-panel account-auth-card"
            aria-labelledby="login-unconfigured-title"
          >
            <h1 id="login-unconfigured-title" className="account-auth-title">
              Sign-in isn&apos;t configured on this server
            </h1>
            <p className="account-auth-copy">
              Accounts are enabled, but no sign-in method is set up yet. Ask
              the server owner to configure Google sign-in or email magic
              links.
            </p>
            <div className="account-actions-row">
              <Link to="/" className="home-button home-button--secondary">
                Go to home
              </Link>
            </div>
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
                {showGoogle && showMagicLink
                  ? "Continue with your Google account, or get a magic link by email. No password needed."
                  : showGoogle
                    ? "Continue with your Google account. No password needed."
                    : "Enter your email and we'll send you a magic link. No password needed."}
              </p>
            </div>

            {alertMessage ? (
              <p className="home-error" role="alert">
                {alertMessage}
              </p>
            ) : null}

            {showGoogle ? (
              <a
                className="home-button account-button--block account-google-button"
                href={`/api/auth/google/start?next=${encodeURIComponent(next)}`}
              >
                <GoogleMark />
                Continue with Google
              </a>
            ) : null}

            {showDivider ? (
              <div
                className="account-auth-divider"
                role="separator"
                aria-label="or"
              >
                <span>or</span>
              </div>
            ) : null}

            {showMagicLink ? (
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
            ) : null}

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
