import * as fs from "node:fs";
import * as path from "node:path";
import { Pool, type PoolClient, type QueryResult, type QueryResultRow } from "pg";

declare global {
  // eslint-disable-next-line no-var
  var __tentranPgPool: Pool | undefined;
  // eslint-disable-next-line no-var
  var __tentranSchemaReady: Promise<void> | undefined;
}

export function isDatabaseConfigured(): boolean {
  return Boolean(process.env.DATABASE_URL?.trim());
}

export function getPool(): Pool {
  const connectionString = process.env.DATABASE_URL?.trim();
  if (!connectionString) {
    throw new Error("DATABASE_URL is not configured.");
  }
  if (!globalThis.__tentranPgPool) {
    const useSsl =
      !/localhost|127\.0\.0\.1/i.test(connectionString) &&
      !/sslmode=disable/i.test(connectionString);
    globalThis.__tentranPgPool = new Pool({
      connectionString,
      max: Number(process.env.PG_POOL_MAX || 10),
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 10_000,
      ssl: useSsl ? { rejectUnauthorized: true } : undefined,
    });
  }
  return globalThis.__tentranPgPool;
}

export async function ensureSchema(): Promise<void> {
  if (!isDatabaseConfigured()) return;
  if (!globalThis.__tentranSchemaReady) {
    globalThis.__tentranSchemaReady = (async () => {
      const schemaPath = path.join(process.cwd(), "sql", "schema.sql");
      const ddl = fs.readFileSync(schemaPath, "utf8");
      await getPool().query(ddl);
    })().catch((err) => {
      globalThis.__tentranSchemaReady = undefined;
      throw err;
    });
  }
  await globalThis.__tentranSchemaReady;
}

export async function dbQuery<T extends QueryResultRow = QueryResultRow>(
  text: string,
  params?: unknown[],
): Promise<QueryResult<T>> {
  await ensureSchema();
  return getPool().query<T>(text, params);
}

export async function withTransaction<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
  await ensureSchema();
  const client = await getPool().connect();
  try {
    await client.query("BEGIN");
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function ensureWorkspaceRow(workspaceId: string, name = "Workspace"): Promise<void> {
  await dbQuery(
    `INSERT INTO workspaces (id, name) VALUES ($1, $2) ON CONFLICT (id) DO NOTHING`,
    [workspaceId, name],
  );
}
