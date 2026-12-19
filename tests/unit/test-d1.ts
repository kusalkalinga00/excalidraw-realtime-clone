import { Database } from "bun:sqlite";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { AccountDb, AccountDbStatement } from "../../src/worker/accounts/store";

const MIGRATION_FILES = [
  "0001_accounts.sql",
  "0002_google_identities.sql",
] as const;

const migrationSql = MIGRATION_FILES.map((file) =>
  readFileSync(resolve(import.meta.dir, "../../migrations", file), "utf8")
).join("\n");

class TestD1Statement implements AccountDbStatement {
  constructor(
    private readonly database: Database,
    private readonly sql: string,
    private readonly params: unknown[] = []
  ) {}

  bind(...values: unknown[]): AccountDbStatement {
    return new TestD1Statement(this.database, this.sql, values);
  }

  first<T = Record<string, unknown>>(): Promise<T | null>;
  first<T = unknown>(colName: string): Promise<T | null>;
  async first<T>(colName?: string): Promise<T | null> {
    const row = this.database.query(this.sql).get(...this.params) as
      | Record<string, unknown>
      | null;
    if (row === null || row === undefined) {
      return null;
    }
    if (colName !== undefined) {
      return (row[colName] as T | undefined) ?? null;
    }
    return row as T;
  }

  async all<T = Record<string, unknown>>(): Promise<{ results: T[] }> {
    const results = this.database.query(this.sql).all(...this.params) as T[];
    return { results };
  }

  async run(): Promise<{ meta: { changes: number } }> {
    const result = this.database.run(this.sql, ...(this.params as never[]));
    return { meta: { changes: result.changes } };
  }
}

class TestD1Database implements AccountDb {
  constructor(private readonly database: Database) {}

  prepare(query: string): AccountDbStatement {
    return new TestD1Statement(this.database, query);
  }
}

export interface TestAccountDb {
  db: AccountDb;
  raw: Database;
}

export const createTestAccountDb = (): TestAccountDb => {
  const raw = new Database(":memory:");
  raw.exec(migrationSql);
  return { db: new TestD1Database(raw), raw };
};
