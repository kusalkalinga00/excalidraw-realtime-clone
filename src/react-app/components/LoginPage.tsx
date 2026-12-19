import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { ArrowLeft } from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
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

export interface LoginPageProps {
  /** Sanitized same-origin path to continue to after sign-in. */
  next: string;
  /** `?error=` value from the login URL (link_expired, google_failed, google_cancelled). */
  error?: string | null;
}

const GoogleMark = () => (
  <svg
    className="size-5 shrink-0"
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
    <main className="min-h-dvh bg-gradient-to-b from-muted/50 via-background to-background px-4 py-6 sm:px-6 sm:py-10">
      <div className="mx-auto flex w-full max-w-md flex-col gap-6">
        <header className="flex items-center">
          <Link
            to="/"
            className="flex min-w-0 items-center gap-2.5 font-semibold tracking-tight"
          >
            <BrandMark />
            <span className="truncate text-[15px]">Realtime whiteboard</span>
          </Link>
        </header>

        {status === "loading" ? (
          <section aria-busy="true" aria-label="Checking your session">
            <Card>
              <CardContent>
                <p className="text-sm text-muted-foreground">
                  Checking your session…
                </p>
              </CardContent>
            </Card>
          </section>
        ) : !enabled ? (
          <section aria-labelledby="login-disabled-title">
            <Card>
              <CardHeader className="gap-2">
                <h1
                  id="login-disabled-title"
                  className="text-2xl font-semibold tracking-tight"
                >
                  Accounts aren&apos;t enabled on this server
                </h1>
                <CardDescription className="text-[15px] leading-relaxed">
                  This server is running in anonymous mode. You can still create
                  and join rooms without an account.
                </CardDescription>
              </CardHeader>
              <CardContent>
                <Button asChild className="h-11 w-full">
                  <Link to="/">Go to home</Link>
                </Button>
              </CardContent>
            </Card>
          </section>
        ) : status === "signed-in" ? (
          <section aria-busy="true" aria-label="Redirecting">
            <Card>
              <CardContent>
                <p className="text-sm text-muted-foreground">
                  Taking you to your rooms…
                </p>
              </CardContent>
            </Card>
          </section>
        ) : sentTo !== null ? (
          <section aria-labelledby="login-sent-title">
            <Card>
              <CardHeader className="gap-2">
                <h1
                  id="login-sent-title"
                  className="text-2xl font-semibold tracking-tight"
                >
                  Check your email
                </h1>
                <p
                  className="text-[15px] leading-relaxed text-muted-foreground"
                  role="status"
                >
                  Check your email — we sent a sign-in link to{" "}
                  <strong className="font-semibold text-foreground wrap-anywhere">
                    {sentTo}
                  </strong>
                  .
                </p>
              </CardHeader>
              <CardContent className="flex flex-col gap-4">
                <p className="text-sm text-muted-foreground">
                  The link expires in 15 minutes and can only be used once.
                </p>
                {devLink ? (
                  <p className="rounded-lg border border-primary/25 bg-primary/5 px-3 py-2.5 text-sm text-muted-foreground">
                    Dev server:{" "}
                    <a
                      href={devLink}
                      className="font-semibold text-primary underline-offset-4 wrap-anywhere hover:underline"
                    >
                      Open sign-in link
                    </a>
                  </p>
                ) : null}
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    type="button"
                    variant="secondary"
                    className="h-10"
                    onClick={handleUseDifferentEmail}
                  >
                    Use a different email
                  </Button>
                </div>
                <Button
                  asChild
                  variant="link"
                  className="h-auto self-start p-0 text-sm font-medium text-muted-foreground hover:text-foreground"
                >
                  <Link to="/">
                    <ArrowLeft className="size-4" aria-hidden="true" />
                    Back to home
                  </Link>
                </Button>
              </CardContent>
            </Card>
          </section>
        ) : unconfigured ? (
          <section aria-labelledby="login-unconfigured-title">
            <Card>
              <CardHeader className="gap-2">
                <h1
                  id="login-unconfigured-title"
                  className="text-2xl font-semibold tracking-tight"
                >
                  Sign-in isn&apos;t configured on this server
                </h1>
                <CardDescription className="text-[15px] leading-relaxed">
                  Accounts are enabled, but no sign-in method is set up yet. Ask
                  the server owner to configure Google sign-in or email magic
                  links.
                </CardDescription>
              </CardHeader>
              <CardContent>
                <Button asChild variant="secondary" className="h-10">
                  <Link to="/">Go to home</Link>
                </Button>
              </CardContent>
            </Card>
          </section>
        ) : (
          <section aria-labelledby="login-title">
            <Card>
              <CardHeader className="gap-2">
                <h1
                  id="login-title"
                  className="text-2xl font-semibold tracking-tight"
                >
                  Sign in
                </h1>
                <CardDescription className="text-[15px] leading-relaxed">
                  {showGoogle && showMagicLink
                    ? "Continue with your Google account, or get a magic link by email. No password needed."
                    : showGoogle
                      ? "Continue with your Google account. No password needed."
                      : "Enter your email and we'll send you a magic link. No password needed."}
                </CardDescription>
              </CardHeader>
              <CardContent className="flex flex-col gap-4">
                {alertMessage ? (
                  <Alert
                    variant="destructive"
                    className="border-destructive/30 bg-destructive/5"
                  >
                    <AlertDescription>{alertMessage}</AlertDescription>
                  </Alert>
                ) : null}

                {showGoogle ? (
                  <Button
                    asChild
                    variant="outline"
                    className="h-12 w-full gap-2.5 text-base font-semibold"
                  >
                    <a
                      href={`/api/auth/google/start?next=${encodeURIComponent(next)}`}
                    >
                      <GoogleMark />
                      Continue with Google
                    </a>
                  </Button>
                ) : null}

                {showDivider ? (
                  <div
                    className="flex items-center gap-3 text-xs font-medium text-muted-foreground"
                    role="separator"
                    aria-label="or"
                  >
                    <span aria-hidden="true" className="h-px flex-1 bg-border" />
                    <span>or</span>
                    <span aria-hidden="true" className="h-px flex-1 bg-border" />
                  </div>
                ) : null}

                {showMagicLink ? (
                  <form
                    className="flex flex-col gap-2"
                    onSubmit={handleSubmit}
                    noValidate
                  >
                    <Label htmlFor={emailId}>Email</Label>
                    <Input
                      ref={inputRef}
                      id={emailId}
                      className="h-11 text-base md:text-sm"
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
                      <p
                        id={errorId}
                        className="text-sm font-medium text-destructive"
                        role="alert"
                      >
                        {emailError}
                      </p>
                    ) : null}
                    {rateLimitedMessage ? (
                      <p
                        className="text-sm font-medium text-destructive"
                        role="alert"
                      >
                        {rateLimitedMessage}
                      </p>
                    ) : null}
                    <Button
                      type="submit"
                      className="mt-2 h-11 w-full"
                      disabled={submitting || rateRemaining > 0}
                      aria-busy={submitting || undefined}
                    >
                      {submitting
                        ? "Sending…"
                        : rateRemaining > 0
                          ? `Try again in ${rateRemaining}s`
                          : "Send sign-in link"}
                    </Button>
                  </form>
                ) : null}

                <Button
                  asChild
                  variant="link"
                  className="h-auto self-start p-0 text-sm font-medium text-muted-foreground hover:text-foreground"
                >
                  <Link to="/">
                    <ArrowLeft className="size-4" aria-hidden="true" />
                    Back to home
                  </Link>
                </Button>
              </CardContent>
            </Card>
          </section>
        )}
      </div>
    </main>
  );
};

export default LoginPage;
