import type { ConnectorAuth } from "./connectorStore";
import { readCredentialFields } from "./credentials";

const FLIPKART_TOKEN_URL =
  "https://api.flipkart.net/oauth-service/oauth/token?grant_type=client_credentials&scope=Seller_Api";
const FLIPKART_SHIPMENTS_FILTER_URL = "https://api.flipkart.net/sellers/v3/shipments/filter/";

async function jsonFetch(url: string, init: RequestInit = {}, fetchImpl: typeof fetch = fetch) {
  const res = await fetchImpl(url, { cache: "no-store", ...init });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(`Flipkart API (${res.status}): ${JSON.stringify(json)}`);
  }
  return json;
}

export async function flipkartData(auth: ConnectorAuth, fetchImpl: typeof fetch = fetch) {
  const [appId, appSecret] = readCredentialFields(auth, 2);
  if (!appId || !appSecret) {
    throw new Error("Flipkart App ID and App Secret are required.");
  }

  const basic = Buffer.from(`${appId}:${appSecret}`).toString("base64");
  const token = (await jsonFetch(
    FLIPKART_TOKEN_URL,
    {
      method: "GET",
      headers: { authorization: `Basic ${basic}`, accept: "application/json" },
    },
    fetchImpl,
  )) as { access_token?: string; expires_in?: number };

  if (!token.access_token) {
    throw new Error("Flipkart did not return an access token.");
  }

  const headers = {
    authorization: `Bearer ${token.access_token}`,
    "content-type": "application/json",
    accept: "application/json",
  };

  const [preDispatch, postDispatch] = await Promise.all([
    jsonFetch(
      FLIPKART_SHIPMENTS_FILTER_URL,
      {
        method: "POST",
        headers,
        body: JSON.stringify({
          filter: {
            type: "preDispatch",
            states: ["APPROVED", "PACKING_IN_PROGRESS", "PACKED", "READY_TO_DISPATCH"],
          },
          pagination: { pageSize: 20 },
        }),
      },
      fetchImpl,
    ),
    jsonFetch(
      FLIPKART_SHIPMENTS_FILTER_URL,
      {
        method: "POST",
        headers,
        body: JSON.stringify({
          filter: {
            type: "postDispatch",
            states: ["SHIPPED", "DELIVERED", "PICKUP_COMPLETE"],
          },
          pagination: { pageSize: 20 },
        }),
      },
      fetchImpl,
    ),
  ]);

  return {
    source: "Flipkart Marketplace Seller API v3",
    tokenExpiresIn: token.expires_in ?? null,
    preDispatchShipments: preDispatch,
    postDispatchShipments: postDispatch,
  };
}

export async function validateFlipkart(auth: ConnectorAuth, fetchImpl: typeof fetch = fetch) {
  await flipkartData(auth, fetchImpl);
}
