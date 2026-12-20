import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { ArrowLeft, Check } from "lucide-react";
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
import { cn } from "@/lib/utils";
import { useAccount } from "../account-context";
import { AccountApiError, requestMagicLink } from "../account-api";
import {
  isSafeDevLink,
  loginErrorMessage,
  mapMagicLinkError,
  remainingRetrySeconds,
  validateEmailInput,
} from "../account-ui";
import SiteHeader from "./SiteHeader";
import SwashHighlight from "./sketchbook/SwashHighlight";

export interface LoginPageProps {
  /** Sanitized same-origin path to continue to after sign-in. */
  next: string;
  /** `?error=` value from the login URL (link_expired, google_failed, google_cancelled). */
  error?: string | null;
}

const sketchPanelClass =
  "rounded-3xl border border-border/80 bg-card/90 shadow-[0_24px_60px_-38px_rgba(28,25,23,0.45)] dark:shadow-[0_24px_60px_-38px_rgba(0,0,0,0.9)]";

const SIGN_IN_BENEFITS = [
  "Rooms you create save to your dashboard",
  "Rename and pin boards across your devices",
  "Google or email magic link — no password to remember",
] as const;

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

const SignInDoodle = ({ className }: { className?: string }) => (
  <svg
    viewBox="0 0 420 236"
    aria-hidden="true"
    focusable="false"
    className={cn("h-auto w-full", className)}
  >
    <g transform="rotate(-1 210 118)">
      <rect
        x="28"
        y="34"
        width="286"
        height="172"
        rx="18"
        className="fill-card stroke-border"
        strokeWidth="2.5"
      />
      <path d="M 28 66 H 314" className="stroke-border" strokeWidth="2" />
      <circle cx="44" cy="50" r="3.5" className="fill-cursor-2" />
      <circle
        cx="56"
        cy="50"
        r="3.5"
        className="fill-highlight stroke-highlight-ink"
        strokeWidth="1"
      />
      <circle cx="68" cy="50" r="3.5" className="fill-cursor-3" />

      <rect
        x="46"
        y="86"
        width="142"
        height="34"
        rx="9"
        className="fill-ink-violet-soft stroke-ink-violet"
        strokeWidth="2.5"
      />
      <path
        d="M 60 103 C 78 97 98 107 118 100 C 132 96 148 102 160 99"
        className="fill-none stroke-ink-violet"
        strokeWidth="2.5"
        strokeLinecap="round"
      />
      <rect
        x="46"
        y="130"
        width="142"
        height="34"
        rx="9"
        className="fill-background stroke-border"
        strokeWidth="2"
      />
      <path
        d="M 60 147 C 76 142 92 150 110 145 C 124 141 138 147 150 144"
        className="fill-none stroke-muted-foreground"
        strokeWidth="2.5"
        strokeLinecap="round"
      />
      <path
        d="M 52 186 C 76 180 98 190 122 184 C 140 180 158 185 176 182"
        className="fill-none stroke-muted-foreground"
        strokeOpacity="0.7"
        strokeWidth="2.5"
        strokeLinecap="round"
        strokeDasharray="5 7"
      />
    </g>

    <g transform="translate(246 72) rotate(4)">
      <rect
        x="0"
        y="0"
        width="112"
        height="104"
        rx="8"
        className="fill-sticky stroke-sticky-ink"
        strokeWidth="2.5"
      />
      <path
        d="M 112 78 L 112 104 L 86 104 Z"
        className="fill-highlight stroke-sticky-ink"
        strokeWidth="2.5"
        strokeLinejoin="round"
      />
      <rect
        x="34"
        y="-11"
        width="44"
        height="17"
        rx="2"
        className="fill-highlight stroke-sticky-ink"
        strokeOpacity="0.35"
        strokeWidth="1.5"
        transform="rotate(2 56 -2)"
      />
      <text
        x="16"
        y="52"
        className="fill-sticky-ink font-hand text-[26px]"
      >
        saved!
      </text>
      <path
        d="M 14 70 C 32 64 48 74 66 68 C 78 64 86 69 94 67"
        className="fill-none stroke-sticky-ink"
        strokeWidth="2.5"
        strokeLinecap="round"
      />
      <path
        d="M 18 86 L 27 94 L 42 78"
        className="fill-none stroke-sticky-ink"
        strokeWidth="3"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </g>

    <g className="landing-float">
      <circle
        cx="330"
        cy="176"
        r="25"
        className="fill-highlight stroke-highlight-ink"
        strokeWidth="2.5"
      />
      <path
        d="M 317 176 L 326 186 L 344 165"
        className="fill-none stroke-highlight-ink"
        strokeWidth="4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </g>

    <g className="landing-cursor landing-cursor--1">
      <g transform="translate(190 126)">
        <path
          d="M 0 0 L 0 23 L 6 17.5 L 10.5 27 L 15 25 L 10.5 16 L 18 15.5 Z"
          className="fill-cursor-1 stroke-white"
          strokeWidth="2"
          strokeLinejoin="round"
        />
        <rect
          x="16"
          y="18"
          width="42"
          height="24"
          rx="12"
          className="fill-cursor-1"
        />
        <text
          x="37"
          y="35"
          textAnchor="middle"
          className="fill-white text-[13px] font-semibold"
        >
          You
        </text>
      </g>
    </g>

    <g className="landing-twinkle">
      <path
        d="M 58 8 C 60 17 63 20 72 22 C 63 24 60 27 58 36 C 56 27 53 24 44 22 C 53 20 56 17 58 8 Z"
        className="fill-highlight stroke-highlight-ink"
        strokeWidth="1.5"
        strokeLinejoin="round"
      />
    </g>
    <g className="landing-twinkle" style={{ animationDelay: "1.5s" }}>
      <path
        d="M 392 44 C 394 52 396 54 404 56 C 396 58 394 60 392 68 C 390 60 388 58 380 56 C 388 54 390 52 392 44 Z"
        className="fill-ink-violet-soft stroke-ink-violet"
        strokeWidth="1.5"
        strokeLinejoin="round"
      />
    </g>
  </svg>
);

const DisabledAccountsDoodle = ({ className }: { className?: string }) => (
  <svg
    viewBox="0 0 160 104"
    aria-hidden="true"
    focusable="false"
    className={cn("h-auto w-32", className)}
  >
    <rect
      x="14"
      y="20"
      width="124"
      height="66"
      rx="14"
      className="fill-card stroke-border"
      strokeWidth="2.5"
    />
    <path d="M 14 42 H 138" className="stroke-border" strokeWidth="2" />
    <circle cx="28" cy="31" r="3" className="fill-cursor-2" />
    <circle
      cx="38"
      cy="31"
      r="3"
      className="fill-highlight stroke-highlight-ink"
      strokeWidth="1"
    />
    <circle cx="48" cy="31" r="3" className="fill-cursor-3" />
    <circle
      cx="72"
      cy="58"
      r="8"
      className="fill-ink-violet-soft stroke-ink-violet"
      strokeWidth="2.5"
    />
    <path
      d="M 56 76 C 60 66 84 66 88 76"
      className="fill-none stroke-ink-violet"
      strokeWidth="2.5"
      strokeLinecap="round"
    />
    <g className="landing-twinkle">
      <path
        d="M 128 8 C 130 16 132 18 140 20 C 132 22 130 24 128 32 C 126 24 124 22 116 20 C 124 18 126 16 128 8 Z"
        className="fill-highlight stroke-highlight-ink"
        strokeWidth="1.5"
        strokeLinejoin="round"
      />
    </g>
  </svg>
);

const UnconfiguredSignInDoodle = ({ className }: { className?: string }) => (
  <svg
    viewBox="0 0 160 104"
    aria-hidden="true"
    focusable="false"
    className={cn("h-auto w-32", className)}
  >
    <rect
      x="14"
      y="22"
      width="124"
      height="62"
      rx="14"
      className="fill-card stroke-border"
      strokeWidth="2.5"
      strokeDasharray="5 6"
    />
    <circle
      cx="64"
      cy="53"
      r="13"
      className="fill-ink-violet-soft stroke-ink-violet"
      strokeWidth="2.5"
    />
    <circle cx="64" cy="53" r="4" className="fill-ink-violet" />
    <path
      d="M 76 53 H 112"
      className="stroke-ink-violet"
      strokeWidth="3"
      strokeLinecap="round"
    />
    <path
      d="M 100 53 V 62 M 109 53 V 60"
      className="stroke-ink-violet"
      strokeWidth="3"
      strokeLinecap="round"
    />
    <g className="landing-twinkle">
      <path
        d="M 124 4 C 126 12 128 14 136 16 C 128 18 126 20 124 28 C 122 20 120 18 112 16 C 120 14 122 12 124 4 Z"
        className="fill-highlight stroke-highlight-ink"
        strokeWidth="1.5"
        strokeLinejoin="round"
      />
    </g>
  </svg>
);

interface LoginCardProps {
  id?: string;
  title: ReactNode;
  titleClassName?: string;
  eyebrow?: ReactNode;
  doodle?: ReactNode;
  description?: ReactNode;
  contentClassName?: string;
  children?: ReactNode;
}

const LoginCard = ({
  id,
  title,
  titleClassName,
  eyebrow,
  doodle,
  description,
  contentClassName,
  children,
}: LoginCardProps) => {
  const hasContent = children !== undefined && children !== null;

  return (
    <Card className={cn("gap-5 py-0", sketchPanelClass)}>
      <CardHeader
        className={cn(
          "gap-3 px-5 pt-6 sm:px-7 sm:pt-7",
          !hasContent && "pb-6 sm:pb-7"
        )}
      >
        {eyebrow}
        {doodle}
        <h1
          id={id}
          className={cn(
            "font-hand text-4xl leading-[1.02] font-normal tracking-tight text-balance sm:text-5xl",
            titleClassName
          )}
        >
          {title}
        </h1>
        {description}
      </CardHeader>
      {hasContent ? (
        <CardContent
          className={cn("px-5 pb-6 sm:px-7 sm:pb-7", contentClassName)}
        >
          {children}
        </CardContent>
      ) : null}
    </Card>
  );
};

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

  const renderShell = (content: ReactNode) => (
    <div className="sketchbook-page landing-paper flex min-h-dvh flex-col text-foreground">
      <SiteHeader currentPage="login" />
      <main className="flex flex-1 flex-col overflow-x-clip">
        <div className="mx-auto flex w-full max-w-6xl flex-1 flex-col px-4 py-8 sm:px-6 sm:py-12">
          {content}
        </div>
      </main>
    </div>
  );

  if (status === "loading") {
    return renderShell(
      <section
        aria-busy="true"
        aria-label="Checking your session"
        className="mx-auto my-auto w-full max-w-md"
      >
        <LoginCard
          title="Checking your session…"
          titleClassName="text-3xl sm:text-4xl"
        />
      </section>
    );
  }

  if (!enabled) {
    return renderShell(
      <section
        aria-labelledby="login-disabled-title"
        className="mx-auto my-auto w-full max-w-md"
      >
        <LoginCard
          id="login-disabled-title"
          title={
            <>
              Accounts aren&apos;t <SwashHighlight>enabled</SwashHighlight> on
              this server
            </>
          }
          titleClassName="text-3xl sm:text-4xl"
          doodle={<DisabledAccountsDoodle />}
          description={
            <CardDescription className="text-[15px] leading-relaxed">
              This server is running in anonymous mode. You can still create and
              join rooms without an account.
            </CardDescription>
          }
        >
          <Button asChild className="h-11 w-full rounded-xl">
            <Link to="/">Go to home</Link>
          </Button>
        </LoginCard>
      </section>
    );
  }

  if (status === "signed-in") {
    return renderShell(
      <section
        aria-busy="true"
        aria-label="Redirecting"
        className="mx-auto my-auto w-full max-w-md"
      >
        <LoginCard
          title="Taking you to your rooms…"
          titleClassName="text-3xl sm:text-4xl"
        />
      </section>
    );
  }

  if (sentTo !== null) {
    return renderShell(
      <section
        aria-labelledby="login-sent-title"
        className="mx-auto my-auto w-full max-w-md"
      >
        <LoginCard
          id="login-sent-title"
          title="Check your email"
          titleClassName="text-3xl sm:text-4xl"
          description={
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
          }
        >
          <div className="flex flex-col gap-4">
            <p className="text-sm text-muted-foreground">
              The link expires in 15 minutes and can only be used once.
            </p>
            {devLink ? (
              <p className="rounded-xl border border-primary/25 bg-primary/5 px-3 py-2.5 text-sm text-muted-foreground">
                Dev server:{" "}
                <a
                  href={devLink}
                  className="rounded-sm font-semibold text-primary underline-offset-4 wrap-anywhere hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-card focus-visible:outline-none"
                >
                  Open sign-in link
                </a>
              </p>
            ) : null}
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                variant="secondary"
                className="h-10 rounded-xl"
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
          </div>
        </LoginCard>
      </section>
    );
  }

  if (unconfigured) {
    return renderShell(
      <section
        aria-labelledby="login-unconfigured-title"
        className="mx-auto my-auto w-full max-w-md"
      >
        <LoginCard
          id="login-unconfigured-title"
          title={
            <>
              Sign-in isn&apos;t <SwashHighlight>configured</SwashHighlight> on
              this server
            </>
          }
          titleClassName="text-3xl sm:text-4xl"
          doodle={<UnconfiguredSignInDoodle />}
          description={
            <CardDescription className="text-[15px] leading-relaxed">
              Accounts are enabled, but no sign-in method is set up yet. Ask
              the server owner to configure Google sign-in or email magic
              links.
            </CardDescription>
          }
        >
          <Button asChild variant="secondary" className="h-10 rounded-xl">
            <Link to="/">Go to home</Link>
          </Button>
        </LoginCard>
      </section>
    );
  }

  return renderShell(
    <div className="mx-auto my-auto grid w-full max-w-4xl items-center gap-8 lg:grid-cols-2 lg:gap-10">
      <section
        aria-labelledby="login-title"
        className="mx-auto w-full max-w-md min-w-0"
      >
        <LoginCard
          id="login-title"
          eyebrow={
            <p className="inline-flex w-fit items-center gap-2 rounded-full border border-border bg-background/70 px-3 py-1 text-xs font-semibold tracking-[0.13em] text-muted-foreground uppercase">
              <span
                className="size-1.5 rounded-full bg-live"
                aria-hidden="true"
              />
              Sign in
            </p>
          }
          title={
            <>
              Welcome <SwashHighlight>back</SwashHighlight>
            </>
          }
          description={
            <CardDescription className="text-[15px] leading-relaxed">
              {showGoogle && showMagicLink
                ? "Continue with your Google account, or get a magic link by email. No password needed."
                : showGoogle
                  ? "Continue with your Google account. No password needed."
                  : "Enter your email and we'll send you a magic link. No password needed."}
            </CardDescription>
          }
          contentClassName="flex flex-col gap-4"
        >
          {alertMessage ? (
            <Alert
              variant="destructive"
              className="rounded-xl border-destructive/30 bg-destructive/5"
            >
              <AlertDescription>{alertMessage}</AlertDescription>
            </Alert>
          ) : null}

          {showGoogle ? (
            <Button
              asChild
              variant="outline"
              className="h-12 w-full gap-2.5 text-base font-semibold rounded-xl"
            >
              <a href={`/api/auth/google/start?next=${encodeURIComponent(next)}`}>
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
              <Label htmlFor={emailId} className="text-sm font-semibold">
                Email
              </Label>
              <Input
                ref={inputRef}
                id={emailId}
                className="h-11 text-base md:text-sm rounded-xl"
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
                className="mt-2 h-11 w-full rounded-xl"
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
        </LoginCard>
      </section>

      <aside
        aria-labelledby="login-benefits-title"
        className="mx-auto hidden w-full max-w-[440px] min-w-0 lg:block"
      >
        <div className="relative w-full">
          <div
            className="absolute inset-x-6 top-7 bottom-0 rotate-2 rounded-[28px] bg-ink-violet-soft"
            aria-hidden="true"
          />
          <div className="landing-doodle-paper relative rounded-[26px] border border-border/80 bg-card p-4 shadow-[0_24px_60px_-38px_rgba(28,25,23,0.45)] dark:shadow-[0_24px_60px_-38px_rgba(0,0,0,0.9)] sm:p-5">
            <SignInDoodle />
            <div className="mt-4">
              <h2
                id="login-benefits-title"
                className="font-hand text-3xl leading-none font-normal tracking-tight"
              >
                Keep your boards close
              </h2>
              <ul className="mt-4 list-none space-y-2.5 p-0">
                {SIGN_IN_BENEFITS.map((benefit) => (
                  <li
                    key={benefit}
                    className="flex items-start gap-2.5 text-sm text-foreground"
                  >
                    <span
                      className="mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full bg-highlight text-highlight-ink"
                      aria-hidden="true"
                    >
                      <Check
                        className="size-3.5"
                        strokeWidth={3}
                        aria-hidden="true"
                      />
                    </span>
                    <span>{benefit}</span>
                  </li>
                ))}
              </ul>
            </div>
          </div>
        </div>
      </aside>
    </div>
  );
};

export default LoginPage;
