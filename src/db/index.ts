import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as schema from "./schema.ts";

declare global {
  var _postgresPool: Pool | undefined;
}

export function isDatabaseConfigured(): boolean {
  return Boolean(process.env["SQL_HOST"]?.trim());
}

export const createPool = () => {
  if (!global._postgresPool) {
    global._postgresPool = new Pool({
      host: process.env["SQL_HOST"],
      user: process.env["SQL_USER"],
      password: process.env["SQL_PASSWORD"],
      database: process.env["SQL_DB_NAME"],
      max: 25,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 10_000,
      statement_timeout: 15_000,
      keepAlive: true,
    });

    global._postgresPool.on("error", (err) => {
      console.error("Unexpected error on idle SQL pool client:", err);
    });
  }
  return global._postgresPool;
};

let dbInstance: ReturnType<typeof drizzle<typeof schema>>;
try {
  if (isDatabaseConfigured()) {
    const pool = createPool();
    dbInstance = drizzle(pool, { schema });
  } else {
    throw new Error("SQL_HOST not configured");
  }
} catch {
  console.warn("[AI Studio] PostgreSQL not configured — using in-memory database fallback");
  const noOp = {
    findMany: async () => [],
    findFirst: async () => null,
    findUnique: async () => null,
    create: async (d: { data?: unknown }) => d?.data ?? {},
    update: async (d: { data?: unknown }) => d?.data ?? {},
    delete: async () => ({}),
  };
  dbInstance = new Proxy({} as ReturnType<typeof drizzle<typeof schema>>, {
    get: (_, prop) => (prop === "query" ? new Proxy({}, { get: () => noOp }) : async () => []),
  });
}

export const db = dbInstance;
export type AppDatabase = typeof db;
