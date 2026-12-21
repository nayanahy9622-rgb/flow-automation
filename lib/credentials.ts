import type { ConnectorAuth } from "./connectorStore";

/**
 * Encodes multi-field API credentials without relying on a delimiter that
 * could appear inside a provider secret (such as "|").
 */
export function encodeCredentialFields(values: string[]): { accessToken: string; credentialFieldsJson: string } {
  return {
    accessToken: values[0] || "",
    credentialFieldsJson: JSON.stringify(values),
  };
}

/**
 * Reads multi-field API credentials from the structured JSON field first,
 * falling back to legacy pipe-delimited `accessToken` strings for older rows.
 */
export function readCredentialFields(auth: Pick<ConnectorAuth, "accessToken" | "providerData">, expectedCount: number): string[] {
  const rawJson = auth.providerData?.credentialFieldsJson;
  if (typeof rawJson === "string" && rawJson.trim()) {
    try {
      const parsed = JSON.parse(rawJson);
      if (Array.isArray(parsed) && parsed.every((item) => typeof item === "string")) {
        return parsed.slice(0, expectedCount);
      }
    } catch {
      // Fall through to legacy format.
    }
  }
  if (expectedCount <= 1) return [auth.accessToken];
  return auth.accessToken.split("|");
}
