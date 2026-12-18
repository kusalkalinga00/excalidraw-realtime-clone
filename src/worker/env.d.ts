export {};

declare global {
  namespace Cloudflare {
    interface Env {
      ROOM_FILES: R2Bucket;
    }
  }
}
