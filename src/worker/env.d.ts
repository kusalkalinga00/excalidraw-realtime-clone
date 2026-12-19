export {};

declare global {
  namespace Cloudflare {
    interface Env {
      /**
       * Optional: D1 database for accounts (only bound with
       * wrangler.accounts.json / ENABLE_ACCOUNTS=1).
       */
      DB?: D1Database;
      /** Optional: Resend API key used to send account magic-link emails. */
      RESEND_API_KEY?: string;
      /** Optional: sender address for account magic-link emails. */
      EMAIL_FROM?: string;
      /** Optional: public app origin used when building magic links. */
      APP_ORIGIN?: string;
      /** Optional: Google OAuth Web client id for "Sign in with Google". */
      GOOGLE_CLIENT_ID?: string;
      /** Optional: Google OAuth Web client secret for "Sign in with Google". */
      GOOGLE_CLIENT_SECRET?: string;
      /**
       * Dev/test only: base URL for the Google OAuth endpoints (`/auth` and
       * `/token`). Honoured only when AUTH_DEV_LINKS=1. Never set in wrangler
       * configs.
       */
      GOOGLE_OAUTH_TEST_BASE_URL?: string;
      /**
       * Dev/test only: return `devLink` from magic-link requests instead of
       * emailing. Never set in wrangler configs.
       */
      AUTH_DEV_LINKS?: string;
      /** Optional: only bound when deployed with wrangler.r2.json (ENABLE_R2=1). */
      ROOM_FILES?: R2Bucket;
      /**
       * Optional: comma-separated exact CORS origins (scheme + host + port),
       * or "*" to allow any origin. Unset allows same-origin requests only.
       */
      ALLOWED_ORIGINS?: string;
    }
  }
}
