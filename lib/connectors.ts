import { providers, type Provider } from "@/lib/oauth";
import { getShopifyApiVersion } from "@/lib/shopify";

export type AuthMode = "oauth2" | "credential" | "manual";
export type ConnectorCapability = "read" | "write" | "webhook" | "sync";
export type ConnectorDefinition = {
  id: string;
  name: string;
  authMode: AuthMode;
  apiVersion?: string;
  scopes?: string[];
  capabilities: ConnectorCapability[];
  official: boolean;
  provider: Provider;
};

const capabilityMap: Record<string, ConnectorCapability[]> = {
  shopify: ["read", "sync", "webhook"],
  "google-sheets": ["read", "sync"],
  gmail: ["read"],
  "google-ads": [],
  meta: ["read"],
  tiktok: ["read"],
  klaviyo: ["read"],
  stripe: ["read", "sync"],
  bigcommerce: ["read", "sync"],
  wix: [],
  amazon: [],
  razorpay: ["read", "sync"],
  woocommerce: ["read", "sync"],
  whatsapp: ["read"],
  shiprocket: ["read", "sync"],
  delhivery: ["read"],
  magento: ["read", "sync"],
  flipkart: ["read", "sync"],
  meesho: [],
  myntra: [],
};

export function connectorDefinitions(): ConnectorDefinition[] {
  return Object.values(providers).map((provider) => ({
    id: provider.id,
    name: provider.name,
    authMode: provider.mode === "oauth" ? "oauth2" : provider.mode === "api-key" ? "credential" : "manual",
    apiVersion: provider.id === "shopify" ? getShopifyApiVersion() : undefined,
    scopes: provider.scopes?.split(/[,\s]+/).filter(Boolean),
    capabilities: capabilityMap[provider.id] || [],
    official: provider.mode !== "manual",
    provider,
  }));
}

export function getConnectorDefinition(id: string) {
  return connectorDefinitions().find((c) => c.id === id);
}

export function assertOfficialCapability(id: string, capability: ConnectorCapability) {
  const c = getConnectorDefinition(id);
  if (!c || !c.official) throw new Error("Unsupported official connector");
  if (!c.capabilities.includes(capability)) throw new Error(`${c.name} does not support ${capability}`);
  return c;
}

export function assertOAuthConfiguration(id: string) {
  const c = getConnectorDefinition(id);
  if (!c) throw new Error("Unknown connector");
  if (c.authMode !== "oauth2") {
    throw new Error(`${c.name} does not use OAuth in this integration; use its documented credential flow.`);
  }
  if (!c.provider.clientId || !c.provider.clientSecret) {
    throw new Error(`${c.name} OAuth is not configured. Configure the official app credentials before connecting.`);
  }
  return c;
}
