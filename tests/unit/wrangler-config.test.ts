import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const readConfig = (name: string): Record<string, unknown> =>
  JSON.parse(readFileSync(resolve(import.meta.dir, "../..", name), "utf8"));

describe("wrangler configs", () => {
  test("default config has no R2 or D1 binding so deploys work without them", () => {
    const config = readConfig("wrangler.json");
    expect(config.r2_buckets).toBeUndefined();
    expect(config.d1_databases).toBeUndefined();
  });

  test("default config schedules the daily account cleanup at 03:17 UTC", () => {
    const config = readConfig("wrangler.json");
    expect(config.triggers).toEqual({ crons: ["17 3 * * *"] });
  });

  test("wrangler.r2.json is the default config plus only the ROOM_FILES bucket", () => {
    const base = readConfig("wrangler.json");
    const { r2_buckets, ...rest } = readConfig("wrangler.r2.json");
    expect(rest).toEqual(base);
    expect(r2_buckets).toEqual([
      { binding: "ROOM_FILES", bucket_name: "excalidraw-room-files" },
    ]);
  });

  test("wrangler.accounts.json is the default config plus only the DB D1 binding", () => {
    const base = readConfig("wrangler.json");
    const { d1_databases, ...rest } = readConfig("wrangler.accounts.json");
    expect(rest).toEqual(base);
    expect(d1_databases).toEqual([
      {
        binding: "DB",
        database_name: "excalidraw-accounts",
        database_id: expect.any(String),
        migrations_dir: "migrations",
      },
    ]);
  });

  test("wrangler.accounts.r2.json is the default config plus only the DB D1 and ROOM_FILES R2 bindings", () => {
    const base = readConfig("wrangler.json");
    const { d1_databases, r2_buckets, ...rest } = readConfig(
      "wrangler.accounts.r2.json"
    );
    expect(rest).toEqual(base);
    expect(d1_databases).toEqual([
      {
        binding: "DB",
        database_name: "excalidraw-accounts",
        database_id: expect.any(String),
        migrations_dir: "migrations",
      },
    ]);
    expect(r2_buckets).toEqual([
      { binding: "ROOM_FILES", bucket_name: "excalidraw-room-files" },
    ]);
  });
});
