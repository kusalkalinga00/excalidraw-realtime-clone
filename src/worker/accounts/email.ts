export const RESEND_EMAILS_ENDPOINT = "https://api.resend.com/emails";
export const MAGIC_LINK_EMAIL_SUBJECT = "Sign in to Excalidraw Realtime";

export interface EmailEnv {
  RESEND_API_KEY?: string;
  EMAIL_FROM?: string;
  APP_ORIGIN?: string;
  AUTH_DEV_LINKS?: string;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  GOOGLE_OAUTH_TEST_BASE_URL?: string;
}

export interface MagicLinkEmailContent {
  subject: string;
  html: string;
  text: string;
}

export type EmailFetch = (
  input: string,
  init?: RequestInit
) => Promise<Response>;

export type SendEmailResult =
  | { ok: true }
  | { ok: false; status: number | null };

export const isDevLinksEnabled = (env: EmailEnv): boolean =>
  env.AUTH_DEV_LINKS === "1";

export const isEmailConfigured = (env: EmailEnv): boolean =>
  typeof env.RESEND_API_KEY === "string" &&
  env.RESEND_API_KEY.trim().length > 0 &&
  typeof env.EMAIL_FROM === "string" &&
  env.EMAIL_FROM.trim().length > 0;

/**
 * Public origin used in emailed links: APP_ORIGIN when it is a valid
 * http/https origin, otherwise the request's own origin.
 */
export const resolveAppOrigin = (
  env: Pick<EmailEnv, "APP_ORIGIN">,
  requestUrl: string
): string => {
  const configured = env.APP_ORIGIN?.trim();
  if (configured) {
    try {
      const parsed = new URL(configured);
      if (parsed.protocol === "http:" || parsed.protocol === "https:") {
        return parsed.origin;
      }
    } catch {
      // Fall back to the request origin.
    }
  }
  return new URL(requestUrl).origin;
};

export const buildMagicLinkUrl = (
  origin: string,
  token: string,
  nextPath: string
): string =>
  `${origin.replace(/\/+$/, "")}/api/auth/verify?token=${encodeURIComponent(token)}&next=${encodeURIComponent(nextPath)}`;

const escapeHtml = (value: string): string =>
  value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");

export const buildMagicLinkEmail = (
  verifyUrl: string
): MagicLinkEmailContent => ({
  subject: MAGIC_LINK_EMAIL_SUBJECT,
  html: `<p>Sign in to Excalidraw Realtime:</p><p><a href="${escapeHtml(verifyUrl)}">Sign in</a></p><p>This link expires in 15 minutes and can only be used once. If you didn't request it, you can ignore this email.</p>`,
  text: `Sign in to Excalidraw Realtime:\n${verifyUrl}\n\nThis link expires in 15 minutes and can only be used once. If you didn't request it, you can ignore this email.`,
});

/** Send the magic link through Resend's HTTP API (no SDK dependency). */
export const sendResendEmail = async (params: {
  apiKey: string;
  from: string;
  to: string;
  content: MagicLinkEmailContent;
  fetchImpl?: EmailFetch;
}): Promise<SendEmailResult> => {
  const fetchImpl = params.fetchImpl ?? fetch;
  try {
    const response = await fetchImpl(RESEND_EMAILS_ENDPOINT, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${params.apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from: params.from,
        to: [params.to],
        subject: params.content.subject,
        html: params.content.html,
        text: params.content.text,
      }),
    });
    if (!response.ok) {
      return { ok: false, status: response.status };
    }
    return { ok: true };
  } catch {
    return { ok: false, status: null };
  }
};

export interface AccountsEnv extends EmailEnv {
  DB?: D1Database;
  ALLOWED_ORIGINS?: string;
}
