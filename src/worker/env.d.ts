export {};

declare global {
  namespace Cloudflare {
    interface Env {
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
