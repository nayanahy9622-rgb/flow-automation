import type { Automation, Connector } from "./types";

// No seeded automation runs or business outcomes. Real records come from the database/runtime.
export const automations: Automation[] = [];

// Honest ecommerce connector catalog.
// "available" means a server-side adapter is implemented in code, NOT that live merchant
// credentials are configured or validated against a production account yet.
export const connectors: Connector[] = [
  {
    id: "shopify",
    name: "Shopify",
    category: "Commerce",
    status: "available",
    description: "OAuth (expiring offline tokens); read-only products, orders, inventory and locations (live store test required)",
  },
  {
    id: "woocommerce",
    name: "WooCommerce",
    category: "Commerce",
    status: "available",
    description: "REST API keys; store status, products, orders and customers (live store test required)",
  },
  {
    id: "bigcommerce",
    name: "BigCommerce",
    category: "Commerce",
    status: "available",
    description: "OAuth; store info, products, orders and customers (live store test required)",
  },
  {
    id: "magento",
    name: "Magento",
    category: "Commerce",
    status: "available",
    description: "Admin bearer token; products and orders via REST V1 (live store test required)",
  },
  {
    id: "flipkart",
    name: "Flipkart",
    category: "Marketplace",
    status: "available",
    description: "Seller API v3 client credentials; pre/post-dispatch shipment search (live seller test required)",
  },
  {
    id: "razorpay",
    name: "Razorpay",
    category: "Payments",
    status: "available",
    description: "API Key ID/Secret; payments, orders and settlements (live merchant test required)",
  },
  {
    id: "stripe",
    name: "Stripe",
    category: "Payments",
    status: "available",
    description: "Stripe Connect OAuth; account, balance and recent charges (live account test required)",
  },
  {
    id: "shiprocket",
    name: "Shiprocket",
    category: "Fulfillment",
    status: "available",
    description: "API bearer token (10-day JWT); external orders read (live account test required)",
  },
  {
    id: "delhivery",
    name: "Delhivery",
    category: "Fulfillment",
    status: "available",
    description: "API token verification via serviceability; AWB tracking requires waybill/ref_id (live test required)",
  },
  {
    id: "whatsapp",
    name: "WhatsApp",
    category: "Messaging",
    status: "available",
    description: "Meta Cloud API token & phone ID; verifies business phone profile (live test required)",
  },
  {
    id: "gmail",
    name: "Gmail",
    category: "Messaging",
    status: "available",
    description: "Google OAuth; read-only profile and latest message metadata/snippets (send actions not implemented)",
  },
  {
    id: "google-sheets",
    name: "Google Sheets",
    category: "Data",
    status: "available",
    description: "Google OAuth; lists spreadsheets and reads up to 100 rows from the first tab of up to 10 recent sheets",
  },
  {
    id: "meta",
    name: "Meta Ads",
    category: "Marketing",
    status: "available",
    description: "OAuth (read-only); account profile and ad accounts list (spend insights reporting pending)",
  },
  {
    id: "klaviyo",
    name: "Klaviyo",
    category: "Marketing",
    status: "available",
    description: "OAuth with PKCE; reads account metadata (live test required)",
  },
  {
    id: "tiktok",
    name: "TikTok",
    category: "Marketing",
    status: "available",
    description: "OAuth; basic user profile read (TikTok Ads/Shop reporting pending)",
  },
  {
    id: "amazon",
    name: "Amazon",
    category: "Marketplace",
    status: "coming-soon",
    description: "SP-API operational data adapter, roles, and marketplace region configuration not yet implemented",
  },
  {
    id: "google-ads",
    name: "Google Ads",
    category: "Marketing",
    status: "coming-soon",
    description: "Requires Google Ads API developer token, customer ID, and reporting adapter",
  },
  {
    id: "wix",
    name: "Wix Stores",
    category: "Commerce",
    status: "coming-soon",
    description: "OAuth flow exists; live Wix store data adapter is not yet implemented",
  },
  {
    id: "meesho",
    name: "Meesho",
    category: "Marketplace",
    status: "coming-soon",
    description: "No verified public seller API adapter configured; credentials are not requested",
  },
  {
    id: "myntra",
    name: "Myntra",
    category: "Marketplace",
    status: "coming-soon",
    description: "Requires approved seller integration via Myntra Partner Services",
  },
  {
    id: "quick-commerce",
    name: "Quick Commerce",
    category: "Marketplace",
    status: "coming-soon",
    description: "No verified provider-specific adapter configured",
  },
];
