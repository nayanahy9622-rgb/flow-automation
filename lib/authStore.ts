import { randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { cookies } from "next/headers";
import { decryptJson, encryptJson, getBlobApiBase, parseBlobStoreId } from "./crypto";
import { dbQuery, ensureWorkspaceRow, isDatabaseConfigured } from "./db";

export type User = {
  id: string;
  email: string;
  name: string;
  passwordHash: string;
  createdAt: number;
};

type Session = {
  userId: string;
  createdAt: number;
  expiresAt: number;
};

export type StoredAutomation = {
  id: string;
  name: string;
  trigger: string;
  action: string;
  status: "draft" | "active" | "paused";
  createdAt: number;
  updatedAt: number;
  userId: string;
};

const BLOB_VERSION = "12";
const SESSION_COOKIE = "tentran_session";
const SESSION_TTL_MS = 1000 * 60 * 60 * 24 * 30;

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

function blobUrl(pathname: string) {
  const token = blobToken();
  const storeId = parseBlobStoreId(token);
  return storeId
    ? `https://${storeId}.private.blob.vercel-storage.com/${pathname}`
    : `${getBlobApiBase()}?url=${encodeURIComponent(pathname)}`;
}

function localFile(name: string) {
  return path.join(process.env.NODE_ENV === "production" ? os.tmpdir() : process.cwd(), ".tentran", name);
}

function localLoad<T>(name: string): T {
  try {
    const file = localFile(name);
    if (!fs.existsSync(file)) return {} as T;
    return decryptJson<T>(fs.readFileSync(file, "utf8"));
  } catch {
    return {} as T;
  }
}

function localSave<T>(name: string, data: T) {
  const file = localFile(name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, encryptJson(data), { encoding: "utf8", mode: 0o600 });
}

function requireDurableStorageInProduction(token: string) {
  if (!token && process.env.NODE_ENV === "production") {
    throw new Error(
      "Durable auth storage is missing in production. Configure DATABASE_URL or BLOB_READ_WRITE_TOKEN.",
    );
  }
}

async function blobLoad<T>(pathname: string, file: string): Promise<T> {
  const token = blobToken();
  requireDurableStorageInProduction(token);
  if (!token) return localLoad<T>(file);
  const res = await fetch(blobUrl(pathname), { headers: blobHeaders(token), cache: "no-store" });
  if (res.status === 404) return {} as T;
  if (!res.ok) throw new Error(`Auth storage read failed (${res.status})`);
  return decryptJson<T>(await res.text());
}

async function blobSave<T>(pathname: string, data: T, file: string): Promise<void> {
  const token = blobToken();
  requireDurableStorageInProduction(token);
  if (!token) {
    localSave(file, data);
    return;
  }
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
  if (!res.ok) throw new Error(`Auth storage write failed (${res.status})`);
}

function hashPassword(password: string, salt = randomBytes(16).toString("hex")) {
  return `${salt}:${scryptSync(password, salt, 64).toString("hex")}`;
}

function checkPassword(password: string, stored: string) {
  const [salt, hex] = stored.split(":");
  if (!salt || !hex) return false;
  const expected = Buffer.from(hex, "hex");
  const actual = scryptSync(password, salt, 64);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

export function workspaceKeyForUser(userId: string): string {
  return `user:${userId}`;
}

export async function createUser(name: string, email: string, password: string): Promise<User> {
  const normalized = email.trim().toLowerCase();
  const displayName = name.trim() || normalized.split("@")[0];
  const passwordHash = hashPassword(password);
  const id = randomBytes(16).toString("hex");
  const createdAt = Date.now();

  if (isDatabaseConfigured()) {
    const existing = await dbQuery<{ id: string }>(`SELECT id FROM users WHERE email = $1`, [normalized]);
    if (existing.rowCount && existing.rowCount > 0) {
      throw new Error("An account with this email already exists.");
    }
    await dbQuery(
      `INSERT INTO users (id, email, name, password_hash, created_at) VALUES ($1, $2, $3, $4, to_timestamp($5 / 1000.0))`,
      [id, normalized, displayName, passwordHash, createdAt],
    );
    await ensureWorkspaceRow(workspaceKeyForUser(id), `${displayName}'s Workspace`);
    return { id, email: normalized, name: displayName, passwordHash, createdAt };
  }

  const users = await blobLoad<Record<string, User>>("tentran/auth/users.json", "users.json");
  if (Object.values(users).some((u) => u.email === normalized)) {
    throw new Error("An account with this email already exists.");
  }
  const user: User = { id, email: normalized, name: displayName, passwordHash, createdAt };
  users[user.id] = user;
  await blobSave("tentran/auth/users.json", users, "users.json");
  return user;
}

export async function findUserByEmail(email: string): Promise<User | null> {
  const normalized = email.trim().toLowerCase();
  if (isDatabaseConfigured()) {
    const res = await dbQuery<{
      id: string;
      email: string;
      name: string;
      password_hash: string;
      created_at: Date;
    }>(`SELECT id, email, name, password_hash, created_at FROM users WHERE email = $1`, [normalized]);
    const row = res.rows[0];
    if (!row) return null;
    return {
      id: row.id,
      email: row.email,
      name: row.name,
      passwordHash: row.password_hash,
      createdAt: new Date(row.created_at).getTime(),
    };
  }
  const users = await blobLoad<Record<string, User>>("tentran/auth/users.json", "users.json");
  return Object.values(users).find((u) => u.email === normalized) || null;
}

export async function authenticate(email: string, password: string): Promise<User | null> {
  const user = await findUserByEmail(email);
  if (!user || !checkPassword(password, user.passwordHash)) return null;
  return user;
}

export async function createSession(userId: string): Promise<string> {
  const id = randomBytes(32).toString("base64url");
  const now = Date.now();
  const expiresAt = now + SESSION_TTL_MS;

  if (isDatabaseConfigured()) {
    await dbQuery(
      `INSERT INTO sessions (id, user_id, created_at, expires_at)
       VALUES ($1, $2, to_timestamp($3 / 1000.0), to_timestamp($4 / 1000.0))`,
      [id, userId, now, expiresAt],
    );
    await ensureWorkspaceRow(workspaceKeyForUser(userId));
    return id;
  }

  const sessions = await blobLoad<Record<string, Session>>("tentran/auth/sessions.json", "sessions.json");
  sessions[id] = { userId, createdAt: now, expiresAt };
  await blobSave("tentran/auth/sessions.json", sessions, "sessions.json");
  return id;
}

export async function getCurrentUser(): Promise<User | null> {
  try {
    const store = await cookies();
    const sid = store.get(SESSION_COOKIE)?.value;
    if (!sid) return null;

    if (isDatabaseConfigured()) {
      const res = await dbQuery<{
        id: string;
        email: string;
        name: string;
        password_hash: string;
        created_at: Date;
      }>(
        `SELECT u.id, u.email, u.name, u.password_hash, u.created_at
         FROM sessions s
         INNER JOIN users u ON u.id = s.user_id
         WHERE s.id = $1 AND s.expires_at > NOW()`,
        [sid],
      );
      const row = res.rows[0];
      if (!row) return null;
      return {
        id: row.id,
        email: row.email,
        name: row.name,
        passwordHash: row.password_hash,
        createdAt: new Date(row.created_at).getTime(),
      };
    }

    const sessions = await blobLoad<Record<string, Session>>("tentran/auth/sessions.json", "sessions.json");
    const session = sessions[sid];
    if (!session || session.expiresAt < Date.now()) return null;
    const users = await blobLoad<Record<string, User>>("tentran/auth/users.json", "users.json");
    return users[session.userId] || null;
  } catch {
    return null;
  }
}

export function sessionCookie(value: string) {
  return {
    name: SESSION_COOKIE,
    value,
    httpOnly: true,
    sameSite: "lax" as const,
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: Math.floor(SESSION_TTL_MS / 1000),
  };
}

export function clearSessionCookie() {
  return {
    name: SESSION_COOKIE,
    value: "",
    httpOnly: true,
    sameSite: "lax" as const,
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 0,
  };
}

export async function listAutomations(userId: string): Promise<StoredAutomation[]> {
  if (isDatabaseConfigured()) {
    const res = await dbQuery<{
      id: string;
      user_id: string;
      name: string;
      trigger: string;
      action: string;
      status: "draft" | "active" | "paused";
      created_at: Date;
      updated_at: Date;
    }>(
      `SELECT id, user_id, name, trigger, action, status, created_at, updated_at
       FROM automations WHERE user_id = $1 ORDER BY updated_at DESC`,
      [userId],
    );
    return res.rows.map((row) => ({
      id: row.id,
      userId: row.user_id,
      name: row.name,
      trigger: row.trigger,
      action: row.action,
      status: row.status,
      createdAt: new Date(row.created_at).getTime(),
      updatedAt: new Date(row.updated_at).getTime(),
    }));
  }

  const all = await blobLoad<Record<string, StoredAutomation>>("tentran/automations/workflows.json", "automations.json");
  return Object.values(all)
    .filter((item) => item.userId === userId)
    .sort((a, b) => b.updatedAt - a.updatedAt);
}

export async function createAutomation(
  userId: string,
  input: Pick<StoredAutomation, "name" | "trigger" | "action">,
): Promise<StoredAutomation> {
  const id = randomBytes(12).toString("hex");
  const now = Date.now();
  const item: StoredAutomation = {
    id,
    userId,
    name: input.name.trim(),
    trigger: input.trigger.trim(),
    action: input.action.trim(),
    status: "draft",
    createdAt: now,
    updatedAt: now,
  };

  if (isDatabaseConfigured()) {
    const workspaceId = workspaceKeyForUser(userId);
    await ensureWorkspaceRow(workspaceId);
    await dbQuery(
      `INSERT INTO automations (id, workspace_id, user_id, name, trigger, action, status, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, to_timestamp($8 / 1000.0), to_timestamp($9 / 1000.0))`,
      [item.id, workspaceId, item.userId, item.name, item.trigger, item.action, item.status, now, now],
    );
    return item;
  }

  const all = await blobLoad<Record<string, StoredAutomation>>("tentran/automations/workflows.json", "automations.json");
  all[item.id] = item;
  await blobSave("tentran/automations/workflows.json", all, "automations.json");
  return item;
}
