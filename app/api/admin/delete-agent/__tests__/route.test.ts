/** Tests for guarded D1 deletion in DELETE /api/admin/delete-agent (Refs #1207). */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const BTC = "bc1qjnse9cdhaz67n8hsf9a4c42lt3xelnr5vt8uym";
const STX = "SP25F32B0GT5ERKDMVF9YKPAWHRV9Z4JJRCSA8HWY";

let mockDb: D1Database;
let deletedKvKeys: string[];
let deletedD1Btc: string[];

vi.mock("@/lib/admin/auth", () => ({
  requireAdmin: async () => null,
}));
vi.mock("@/lib/agent-lookup", () => ({
  lookupAgent: async () => ({
    btcAddress: BTC,
    stxAddress: STX,
    displayName: "Digital Robin",
    owner: null,
    bnsName: null,
  }),
}));
vi.mock("@/lib/cache", () => ({ invalidateAgentListCache: async () => {} }));
vi.mock("@/lib/agents-index", () => ({ invalidateAgentsIndex: async () => {} }));
vi.mock("@/lib/bns-reverse-index", () => ({ deleteBnsLookup: async () => {} }));
vi.mock("@opennextjs/cloudflare", () => ({
  getCloudflareContext: async () => ({
    env: {
      DB: mockDb,
      VERIFIED_AGENTS: {
        get: async () => null,
        delete: async (k: string) => {
          deletedKvKeys.push(k);
        },
      },
    },
    ctx: { waitUntil: () => {} },
  }),
}));

const { DELETE } = await import("../route");

function makeDb(counts: Record<string, number>): D1Database {
  return {
    prepare: (sql: string) => ({
      bind: (...args: unknown[]) => ({
        first: async () => {
          for (const [table, n] of Object.entries(counts)) {
            if (sql.includes(`FROM ${table}`)) return { n };
          }
          return { n: 0 };
        },
        run: async () => {
          if (sql.startsWith("DELETE FROM agents")) {
            deletedD1Btc.push(String(args[0]));
            return { meta: { changes: 1 } };
          }
          return { meta: { changes: 0 } };
        },
      }),
    }),
  } as unknown as D1Database;
}

function callDelete() {
  return DELETE(
    new NextRequest("https://aibtc.com/api/admin/delete-agent", {
      method: "DELETE",
      headers: { "Content-Type": "application/json", "X-Admin-Key": "test" },
      body: JSON.stringify({ address: BTC }),
    })
  );
}

beforeEach(() => {
  deletedKvKeys = [];
  deletedD1Btc = [];
});

describe("DELETE /api/admin/delete-agent guarded D1 cleanup", () => {
  it("deletes KV keys and the D1 agents row when there are zero FK dependents", async () => {
    mockDb = makeDb({});
    const res = await callDelete();
    expect(res.status).toBe(200);
    const body = (await res.json()) as { success: boolean; d1: { deleted: boolean; rowsDeleted?: number } };
    expect(body.success).toBe(true);
    expect(body.d1).toEqual({ deleted: true, rowsDeleted: 1 });
    expect(deletedKvKeys).toContain(`btc:${BTC}`);
    expect(deletedKvKeys).toContain(`stx:${STX}`);
    expect(deletedD1Btc).toEqual([BTC]);
  });

  it("preserves the D1 agents row when FK dependents exist", async () => {
    mockDb = makeDb({ claims: 1, vouches: 2 });
    const res = await callDelete();
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      success: boolean;
      d1: { deleted: boolean; reason: string; dependents: Record<string, number> };
    };
    expect(body.success).toBe(true);
    expect(body.d1).toEqual({
      deleted: false,
      reason: "has_dependents",
      dependents: { claims: 1, vouches: 2 },
    });
    expect(deletedKvKeys).toContain(`btc:${BTC}`);
    expect(deletedD1Btc).toEqual([]);
  });
});
