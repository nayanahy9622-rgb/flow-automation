import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";

type EncryptedEnvelope = {
  iv: string;
  tag: string;
  d: string;
};

function resolveSecret(): string {
  const configured = process.env.ENCRYPTION_KEY?.trim();
  if (configured) return configured;
  if (process.env.NODE_ENV === "production") {
    throw new Error("ENCRYPTION_KEY must be configured in production.");
  }
  return "tentran-local-development-only-key";
}

function deriveKey(fallbackKey?: string): Buffer {
  return createHash("sha256").update(fallbackKey || resolveSecret()).digest();
}

export function encryptJson(value: unknown): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", deriveKey(), iv);
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(value), "utf8"), cipher.final()]);
  const envelope: EncryptedEnvelope = {
    iv: iv.toString("base64"),
    tag: cipher.getAuthTag().toString("base64"),
    d: ciphertext.toString("base64"),
  };
  return JSON.stringify(envelope);
}

export function decryptJson<T>(raw: string): T {
  const envelope = JSON.parse(raw) as Partial<EncryptedEnvelope>;
  if (!envelope || typeof envelope.iv !== "string" || typeof envelope.tag !== "string" || typeof envelope.d !== "string") {
    throw new Error("Invalid encrypted payload format.");
  }
  const decipher = createDecipheriv("aes-256-gcm", deriveKey(), Buffer.from(envelope.iv, "base64"));
  decipher.setAuthTag(Buffer.from(envelope.tag, "base64"));
  const plaintext = Buffer.concat([decipher.update(Buffer.from(envelope.d, "base64")), decipher.final()]).toString("utf8");
  return JSON.parse(plaintext) as T;
}

export function isEncryptedEnvelope(raw: string): boolean {
  return raw.startsWith("{") && raw.includes('"iv"') && raw.includes('"tag"') && raw.includes('"d"');
}

export function safeRedirectPath(candidate: string | null | undefined, fallback = "/"): string {
  if (!candidate) return fallback;
  if (!candidate.startsWith("/") || candidate.startsWith("//") || candidate.includes("\\")) {
    return fallback;
  }
  return candidate;
}

export function getBlobApiBase(): string {
  return "https://blob.vercel-storage.com";
}

export function parseBlobStoreId(token: string): string {
  const parts = token.split("_");
  return parts.length >= 5 && parts[0] === "vercel" && parts[1] === "blob" ? parts[3] : "";
}
