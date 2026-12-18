export {};

declare global {
  namespace Cloudflare {
    interface Env {
      /** Optional: only bound when deployed with wrangler.r2.json (ENABLE_R2=1). */
      ROOM_FILES?: R2Bucket;
    }
  }
}
