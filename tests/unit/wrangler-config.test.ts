import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const readConfig = (name: string): Record<string, unknown> =>
  JSON.parse(readFileSync(resolve(import.meta.dir, "../..", name), "utf8"));

describe("wrangler configs", () => {
  test("default config has no R2 binding so deploys work without R2", () => {
    expect(readConfig("wrangler.json").r2_buckets).toBeUndefined();
  });

  test("wrangler.r2.json is the default config plus only the ROOM_FILES bucket", () => {
    const base = readConfig("wrangler.json");
    const { r2_buckets, ...rest } = readConfig("wrangler.r2.json");
    expect(rest).toEqual(base);
    expect(r2_buckets).toEqual([
      { binding: "ROOM_FILES", bucket_name: "excalidraw-room-files" },
    ]);
  });
});
