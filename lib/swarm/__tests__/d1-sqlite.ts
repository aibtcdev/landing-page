/**
 * Test helper: a D1Database backed by node:sqlite in memory, with the Swarm
 * migration (migrations/035_swarm.sql) applied. Covers the D1 surface
 * lib/swarm/db.ts uses (prepare/bind/run/first/all, batch). Not a test file itself.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";

const SWARM_MIGRATIONS = [
  path.resolve(__dirname, "../../../migrations/035_swarm.sql"),
  path.resolve(__dirname, "../../../migrations/036_swarm_creator_address.sql"),
  path.resolve(__dirname, "../../../migrations/037_swarm_source_post.sql"),
];

class Statement {
  constructor(
    private readonly sql: DatabaseSync,
    private readonly query: string,
    private readonly params: SQLInputValue[] = []
  ) {}
  bind(...params: unknown[]) {
    return new Statement(this.sql, this.query, params as SQLInputValue[]);
  }
  async run() {
    const r = this.sql.prepare(this.query).run(...this.params);
    return { success: true, results: [], meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } };
  }
  async first<T>() {
    const row = this.sql.prepare(this.query).get(...this.params);
    return (row ? { ...row } : null) as T | null;
  }
  async all<T>() {
    const rows = this.sql.prepare(this.query).all(...this.params);
    return { success: true, results: rows.map((r) => ({ ...r })) as T[], meta: {} };
  }
}

export function sqliteD1(): { db: D1Database; sql: DatabaseSync } {
  const sql = new DatabaseSync(":memory:");
  for (const file of SWARM_MIGRATIONS) {
    sql.exec(readFileSync(file, "utf8"));
  }
  const db = {
    prepare: (query: string) => new Statement(sql, query),
    // D1 runs a batch as one transaction: all statements succeed or none do.
    batch: async (stmts: Statement[]) => {
      sql.exec("BEGIN");
      try {
        const out = [];
        for (const s of stmts) out.push(await s.run());
        sql.exec("COMMIT");
        return out;
      } catch (err) {
        sql.exec("ROLLBACK");
        throw err;
      }
    },
  };
  return { db: db as unknown as D1Database, sql };
}
