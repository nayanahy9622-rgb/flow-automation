import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { getCurrentUser, workspaceKeyForUser } from "@/lib/authStore";
import { decryptJson, encryptJson, getBlobApiBase, isEncryptedEnvelope, parseBlobStoreId } from "./crypto";
import { dbQuery, ensureWorkspaceRow, isDatabaseConfigured } from "./db";

export type ConnectorAuth = {
  accessToken: string;
  refreshToken?: string;
  expiresAt?: number;
  tokenType?: string;
  scope?: string;
  connectedAt: number;
  meta: string | null;
  providerData?: Record<string, string | boolean>;
};

const BLOB_VERSION = "12";

function localDir() {
  return path.join(process.env.NODE_ENV === "production" ? os.tmpdir() : process.cwd(), ".tentran");
}

function localFile() {
  return path.join(localDir(), "connectors.json");
}

function localLoad(): Record<string, ConnectorAuth> {
  try {
    const file = localFile();
    if (!fs.existsSync(file)) return {};
    const raw = fs.readFileSync(file, "utf8");
    return isEncryptedEnvelope(raw)
      ? decryptJson<Record<string, ConnectorAuth>>(raw)
      : (JSON.parse(raw) as Record<string, ConnectorAuth>);
  } catch {
    return {};
  }
}

function localSave(data: Record<string, ConnectorAuth>) {
  fs.mkdirSync(localDir(), { recursive: true });
  fs.writeFileSync(localFile(), encryptJson(data), { encoding: "utf8", mode: 0o600 });
}

function blobToken() {
  return process.env.BLOB_READ_WRITE_TOKEN || "";
}

function blobHeaders(token: string) {
  const headers: Record<string, string> = {
    authorization: `Bearer ${token}`,
    "x-api-version": BLOB_VERSION,
  };
  const storeId = parseBlobStoreId(token);
  if (storeId) headers["x-vercel-blob-store-id"] = storeId;
  return headers;
}

function blobPath(workspace: string) {
  return `tentran/workspaces/${workspace}/connectors.json`;
}

function requireDurableStorageInProduction(token: string) {
  if (!token && process.env.NODE_ENV === "production") {
    throw new Error(
      "Durable connector storage is missing in production. Configure DATABASE_URL or BLOB_READ_WRITE_TOKEN.",
    );
  }
}

async function blobLoad(workspace: string): Promise<Record<string, ConnectorAuth>> {
  const token = blobToken();
  requireDurableStorageInProduction(token);
  if (!token) return localLoad();
  const storeId = parseBlobStoreId(token);
  const pathname = blobPath(workspace);
  const url = storeId
    ? `https://${storeId}.private.blob.vercel-storage.com/${pathname}`
    : `${getBlobApiBase()}?url=${encodeURIComponent(pathname)}`;
  const res = await fetch(url, { headers: blobHeaders(token), cache: "no-store" });
  if (res.status === 404) return {};
  if (!res.ok) throw new Error(`Connector storage read failed (${res.status})`);
  return decryptJson<Record<string, ConnectorAuth>>(await res.text());
}

async function blobSave(workspace: string, data: Record<string, ConnectorAuth>): Promise<void> {
  const token = blobToken();
  requireDurableStorageInProduction(token);
  if (!token) {
    localSave(data);
    return;
  }
  const pathname = blobPath(workspace);
  const res = await fetch(`${getBlobApiBase()}?pathname=${encodeURIComponent(pathname)}`, {
    method: "PUT",
    headers: {
      ...blobHeaders(token),
      access: "private",
      "x-add-random-suffix": "0",
      "x-allow-overwrite": "1",
      "x-content-type": "application/json",
    },
    body: encryptJson(data),
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`Connector storage write failed (${res.status})`);
}

export async function requireWorkspaceId(): Promise<string> {
  const user = await getCurrentUser();
  if (!user) throw new Error("unauthorized");
  return workspaceKeyForUser(user.id);
}

export function getConnectorStorageBackend(): "postgres" | "vercel-blob" | "local-dev" {
  if (isDatabaseConfigured()) return "postgres";
  if (blobToken()) return "vercel-blob";
  return "local-dev";
}

export async function getConnectorForWorkspace(workspace: string, id: string): Promise<ConnectorAuth | undefined> {
  if (isDatabaseConfigured()) {
    const res = await dbQuery<{ encrypted_payload: string }>(
      `SELECT encrypted_payload FROM connector_credentials WHERE workspace_id = $1 AND connector_id = $2`,
      [workspace, id],
    );
    const row = res.rows[0];
    return row ? decryptJson<ConnectorAuth>(row.encrypted_payload) : undefined;
  }
  const data = await blobLoad(workspace);
  return data[`connector:${id}`];
}

export async function setConnectorForWorkspace(workspace: string, id: string, auth: ConnectorAuth): Promise<void> {
  if (isDatabaseConfigured()) {
    await ensureWorkspaceRow(workspace);
    await dbQuery(
      `INSERT INTO connector_credentials (workspace_id, connector_id, encrypted_payload, connected_at, updated_at)
       VALUES ($1, $2, $3, to_timestamp($4 / 1000.0), NOW())
       ON CONFLICT (workspace_id, connector_id)
       DO UPDATE SET encrypted_payload = EXCLUDED.encrypted_payload, updated_at = NOW()`,
      [workspace, id, encryptJson(auth), auth.connectedAt || Date.now()],
    );
    return;
  }
  const data = await blobLoad(workspace);
  data[`connector:${id}`] = auth;
  await blobSave(workspace, data);
}

export async function removeConnectorForWorkspace(workspace: string, id: string): Promise<void> {
  if (isDatabaseConfigured()) {
    await dbQuery(`DELETE FROM connector_credentials WHERE workspace_id = $1 AND connector_id = $2`, [workspace, id]);
    return;
  }
  const data = await blobLoad(workspace);
  delete data[`connector:${id}`];
  await blobSave(workspace, data);
}

export async function migrateWorkspace(from: string, to: string): Promise<void> {
  if (!from || !to || from === to) return;
  if (isDatabaseConfigured()) {
    await ensureWorkspaceRow(to);
    await dbQuery(
      `INSERT INTO connector_credentials (workspace_id, connector_id, encrypted_payload, connected_at, updated_at)
       SELECT $2, connector_id, encrypted_payload, connected_at, NOW()
       FROM connector_credentials WHERE workspace_id = $1
       ON CONFLICT (workspace_id, connector_id) DO NOTHING`,
      [from, to],
    );
    return;
  }
  const source = await blobLoad(from);
  if (!Object.keys(source).length) return;
  const target = await blobLoad(to);
  await blobSave(to, { ...source, ...target });
}

export async function getConnectorAsync(id: string): Promise<ConnectorAuth | undefined> {
  const workspace = await requireWorkspaceId();
  return getConnectorForWorkspace(workspace, id);
}

export async function setConnectorAsync(id: string, auth: ConnectorAuth): Promise<void> {
  const workspace = await requireWorkspaceId();
  await setConnectorForWorkspace(workspace, id, auth);
}

export async function removeConnectorAsync(id: string): Promise<void> {
  const workspace = await requireWorkspaceId();
  await removeConnectorForWorkspace(workspace, id);
}

// Local-only helpers retained only for non-production fallback/compatibility.
export function getConnector(id: string): ConnectorAuth | undefined {
  return localLoad()[`connector:${id}`];
}
export function setConnector(id: string, auth: ConnectorAuth): void {
  const data = localLoad();
  data[`connector:${id}`] = auth;
  localSave(data);
}
export function removeConnector(id: string): void {
  const data = localLoad();
  delete data[`connector:${id}`];
  localSave(data);
}
export function listAuth(): Record<string, ConnectorAuth> {
  return localLoad();
}
