import { randomBytes } from "node:crypto";
import type { PoolClient } from "pg";
import type { ConnectorAuth } from "./connectorStore";
import { dbQuery, ensureWorkspaceRow, isDatabaseConfigured, withTransaction } from "./db";
import {
  fetchShopifyResources,
  type ShopifyInventoryItemNode,
  type ShopifyLocationNode,
  type ShopifyOrderNode,
  type ShopifyProductNode,
  type ShopifyResourceCursors,
  type ShopifyResourceName,
} from "./shopify";

export type ShopifySyncSummary = {
  runId: string;
  workspaceId: string;
  shop: string;
  resource: ShopifyResourceName;
  pagesFetched: number;
  counts: {
    products: number;
    variants: number;
    orders: number;
    lineItems: number;
    locations: number;
    inventoryItems: number;
    inventoryLevels: number;
  };
  cursors: ShopifyResourceCursors;
  hasMore: Record<"products" | "orders" | "inventory" | "locations", boolean>;
  syncedAt: string;
};

async function upsertRaw(
  client: PoolClient,
  workspaceId: string,
  stream: string,
  externalId: string,
  payload: unknown,
) {
  await client.query(
    `INSERT INTO raw_records (workspace_id, provider, stream, external_id, payload, synced_at)
     VALUES ($1, 'shopify', $2, $3, $4::jsonb, NOW())
     ON CONFLICT (workspace_id, provider, stream, external_id)
     DO UPDATE SET payload = EXCLUDED.payload, synced_at = NOW()`,
    [workspaceId, stream, externalId, JSON.stringify(payload)],
  );
}

export async function persistShopifyProducts(
  client: PoolClient,
  workspaceId: string,
  nodes: ShopifyProductNode[],
): Promise<{ products: number; variants: number }> {
  let variantCount = 0;
  for (const product of nodes) {
    await upsertRaw(client, workspaceId, "product", product.id, product);
    await client.query(
      `INSERT INTO products (
         workspace_id, provider, external_id, title, handle, status, vendor, product_type,
         source_created_at, source_updated_at, synced_at
       ) VALUES ($1, 'shopify', $2, $3, $4, $5, $6, $7, $8, $9, NOW())
       ON CONFLICT (workspace_id, provider, external_id)
       DO UPDATE SET
         title = EXCLUDED.title,
         handle = EXCLUDED.handle,
         status = EXCLUDED.status,
         vendor = EXCLUDED.vendor,
         product_type = EXCLUDED.product_type,
         source_updated_at = EXCLUDED.source_updated_at,
         synced_at = NOW()`,
      [
        workspaceId,
        product.id,
        product.title,
        product.handle,
        product.status,
        product.vendor,
        product.productType,
        product.createdAt,
        product.updatedAt,
      ],
    );

    for (const variant of product.variants?.nodes || []) {
      variantCount++;
      const parsedPrice = variant.price != null ? Number(variant.price) : null;
      await client.query(
        `INSERT INTO product_variants (
           workspace_id, provider, external_id, product_external_id, title, sku, price,
           inventory_quantity, inventory_item_external_id, tracked, synced_at
         ) VALUES ($1, 'shopify', $2, $3, $4, $5, $6, $7, $8, $9, NOW())
         ON CONFLICT (workspace_id, provider, external_id)
         DO UPDATE SET
           product_external_id = EXCLUDED.product_external_id,
           title = EXCLUDED.title,
           sku = EXCLUDED.sku,
           price = EXCLUDED.price,
           inventory_quantity = EXCLUDED.inventory_quantity,
           inventory_item_external_id = EXCLUDED.inventory_item_external_id,
           tracked = EXCLUDED.tracked,
           synced_at = NOW()`,
        [
          workspaceId,
          variant.id,
          product.id,
          variant.title,
          variant.sku,
          Number.isFinite(parsedPrice) ? parsedPrice : null,
          variant.inventoryQuantity,
          variant.inventoryItem?.id || null,
          variant.inventoryItem?.tracked ?? null,
        ],
      );
    }
  }
  return { products: nodes.length, variants: variantCount };
}

export async function persistShopifyOrders(
  client: PoolClient,
  workspaceId: string,
  nodes: ShopifyOrderNode[],
): Promise<{ orders: number; lineItems: number }> {
  let lineCount = 0;
  for (const order of nodes) {
    await upsertRaw(client, workspaceId, "order", order.id, order);
    const amountRaw = order.totalPriceSet?.shopMoney?.amount;
    const totalAmount = amountRaw != null ? Number(amountRaw) : null;
    await client.query(
      `INSERT INTO orders (
         workspace_id, provider, external_id, order_name, financial_status, fulfillment_status,
         total_amount, currency_code, source_created_at, processed_at, synced_at
       ) VALUES ($1, 'shopify', $2, $3, $4, $5, $6, $7, $8, $9, NOW())
       ON CONFLICT (workspace_id, provider, external_id)
       DO UPDATE SET
         order_name = EXCLUDED.order_name,
         financial_status = EXCLUDED.financial_status,
         fulfillment_status = EXCLUDED.fulfillment_status,
         total_amount = EXCLUDED.total_amount,
         currency_code = EXCLUDED.currency_code,
         processed_at = EXCLUDED.processed_at,
         synced_at = NOW()`,
      [
        workspaceId,
        order.id,
        order.name,
        order.displayFinancialStatus,
        order.displayFulfillmentStatus,
        Number.isFinite(totalAmount) ? totalAmount : null,
        order.totalPriceSet?.shopMoney?.currencyCode || null,
        order.createdAt,
        order.processedAt,
      ],
    );

    const items = order.lineItems?.nodes || [];
    for (let i = 0; i < items.length; i++) {
      lineCount++;
      const item = items[i];
      const lineKey = `${i}:${item.variant?.id || item.sku || item.title}`;
      await client.query(
        `INSERT INTO order_line_items (
           workspace_id, provider, order_external_id, line_key, variant_external_id, sku, title, quantity, synced_at
         ) VALUES ($1, 'shopify', $2, $3, $4, $5, $6, $7, NOW())
         ON CONFLICT (workspace_id, provider, order_external_id, line_key)
         DO UPDATE SET
           variant_external_id = EXCLUDED.variant_external_id,
           sku = EXCLUDED.sku,
           title = EXCLUDED.title,
           quantity = EXCLUDED.quantity,
           synced_at = NOW()`,
        [workspaceId, order.id, lineKey, item.variant?.id || null, item.sku, item.title, item.quantity],
      );
    }
  }
  return { orders: nodes.length, lineItems: lineCount };
}

export async function persistShopifyLocations(
  client: PoolClient,
  workspaceId: string,
  nodes: ShopifyLocationNode[],
): Promise<number> {
  for (const location of nodes) {
    await upsertRaw(client, workspaceId, "location", location.id, location);
    await client.query(
      `INSERT INTO locations (
         workspace_id, provider, external_id, name, is_active, city, province, country, synced_at
       ) VALUES ($1, 'shopify', $2, $3, $4, $5, $6, $7, NOW())
       ON CONFLICT (workspace_id, provider, external_id)
       DO UPDATE SET
         name = EXCLUDED.name,
         is_active = EXCLUDED.is_active,
         city = EXCLUDED.city,
         province = EXCLUDED.province,
         country = EXCLUDED.country,
         synced_at = NOW()`,
      [
        workspaceId,
        location.id,
        location.name,
        location.isActive,
        location.address?.city || null,
        location.address?.province || null,
        location.address?.country || null,
      ],
    );
  }
  return nodes.length;
}

export async function persistShopifyInventory(
  client: PoolClient,
  workspaceId: string,
  nodes: ShopifyInventoryItemNode[],
): Promise<{ inventoryItems: number; inventoryLevels: number }> {
  let levelCount = 0;
  for (const item of nodes) {
    await upsertRaw(client, workspaceId, "inventory", item.id, item);
    await client.query(
      `INSERT INTO inventory_items (workspace_id, provider, external_id, sku, tracked, synced_at)
       VALUES ($1, 'shopify', $2, $3, $4, NOW())
       ON CONFLICT (workspace_id, provider, external_id)
       DO UPDATE SET sku = EXCLUDED.sku, tracked = EXCLUDED.tracked, synced_at = NOW()`,
      [workspaceId, item.id, item.sku, item.tracked],
    );

    for (const level of item.inventoryLevels?.nodes || []) {
      if (!level.location?.id) continue;
      levelCount++;
      const available = level.quantities?.find((q) => q.name === "available")?.quantity ?? null;
      const onHand = level.quantities?.find((q) => q.name === "on_hand")?.quantity ?? null;
      await client.query(
        `INSERT INTO inventory_levels (
           workspace_id, provider, external_id, inventory_item_external_id, location_external_id,
           available, on_hand, synced_at
         ) VALUES ($1, 'shopify', $2, $3, $4, $5, $6, NOW())
         ON CONFLICT (workspace_id, provider, external_id)
         DO UPDATE SET
           available = EXCLUDED.available,
           on_hand = EXCLUDED.on_hand,
           synced_at = NOW()`,
        [workspaceId, level.id, item.id, level.location.id, available, onHand],
      );
    }
  }
  return { inventoryItems: nodes.length, inventoryLevels: levelCount };
}

export async function syncShopifyToPostgres(
  workspaceId: string,
  auth: ConnectorAuth,
  options: {
    resource?: ShopifyResourceName;
    pageSize?: number;
    maxPages?: number;
    cursors?: ShopifyResourceCursors;
    fetchImpl?: typeof fetch;
  } = {},
): Promise<ShopifySyncSummary> {
  if (!isDatabaseConfigured()) {
    throw new Error("DATABASE_URL is not configured. Configure PostgreSQL before running durable Shopify sync.");
  }

  const resource = options.resource || "all";
  const pageSize = Math.min(Math.max(options.pageSize ?? 25, 1), 50);
  const maxPages = Math.min(Math.max(options.maxPages ?? 4, 1), 20);
  const runId = `sync_${randomBytes(12).toString("hex")}`;

  await ensureWorkspaceRow(workspaceId);
  await dbQuery(
    `INSERT INTO sync_runs (id, workspace_id, provider, resource, status, cursor_state, started_at)
     VALUES ($1, $2, 'shopify', $3, 'running', $4::jsonb, NOW())`,
    [runId, workspaceId, resource, JSON.stringify(options.cursors || {})],
  );

  const counts = {
    products: 0,
    variants: 0,
    orders: 0,
    lineItems: 0,
    locations: 0,
    inventoryItems: 0,
    inventoryLevels: 0,
  };
  const nextCursors: ShopifyResourceCursors = { ...(options.cursors || {}) };
  const hasMore = { products: false, orders: false, inventory: false, locations: false };
  let pagesFetched = 0;
  let lastShop = "";
  let syncedAt = new Date().toISOString();

  try {
    let active: Record<"products" | "orders" | "inventory" | "locations", boolean> = {
      products: resource === "all" || resource === "products",
      orders: resource === "all" || resource === "orders",
      inventory: resource === "all" || resource === "inventory",
      locations: resource === "all" || resource === "locations",
    };

    for (let page = 0; page < maxPages; page++) {
      const result = await fetchShopifyResources(auth, {
        resource,
        limit: pageSize,
        cursors: nextCursors,
        workspaceId,
        fetchImpl: options.fetchImpl,
      });
      lastShop = result.shop;
      syncedAt = result.syncedAt;
      pagesFetched++;

      await withTransaction(async (client) => {
        if (active.products && result.data.products) {
          const nodes = result.data.products.edges.map((e) => e.node);
          const persisted = await persistShopifyProducts(client, workspaceId, nodes);
          counts.products += persisted.products;
          counts.variants += persisted.variants;
          nextCursors.products = result.data.products.pageInfo.endCursor;
          hasMore.products = result.data.products.pageInfo.hasNextPage;
          active.products = hasMore.products;
        }
        if (active.orders && result.data.orders) {
          const nodes = result.data.orders.edges.map((e) => e.node);
          const persisted = await persistShopifyOrders(client, workspaceId, nodes);
          counts.orders += persisted.orders;
          counts.lineItems += persisted.lineItems;
          nextCursors.orders = result.data.orders.pageInfo.endCursor;
          hasMore.orders = result.data.orders.pageInfo.hasNextPage;
          active.orders = hasMore.orders;
        }
        if (active.locations && result.data.locations) {
          const nodes = result.data.locations.edges.map((e) => e.node);
          counts.locations += await persistShopifyLocations(client, workspaceId, nodes);
          nextCursors.locations = result.data.locations.pageInfo.endCursor;
          hasMore.locations = result.data.locations.pageInfo.hasNextPage;
          active.locations = hasMore.locations;
        }
        if (active.inventory && result.data.inventory) {
          const nodes = result.data.inventory.edges.map((e) => e.node);
          const persisted = await persistShopifyInventory(client, workspaceId, nodes);
          counts.inventoryItems += persisted.inventoryItems;
          counts.inventoryLevels += persisted.inventoryLevels;
          nextCursors.inventory = result.data.inventory.pageInfo.endCursor;
          hasMore.inventory = result.data.inventory.pageInfo.hasNextPage;
          active.inventory = hasMore.inventory;
        }
      });

      if (!active.products && !active.orders && !active.inventory && !active.locations) break;
    }

    await dbQuery(
      `UPDATE sync_runs
       SET status = 'succeeded', cursor_state = $2::jsonb, record_counts = $3::jsonb, finished_at = NOW()
       WHERE id = $1`,
      [runId, JSON.stringify(nextCursors), JSON.stringify(counts)],
    );

    return { runId, workspaceId, shop: lastShop, resource, pagesFetched, counts, cursors: nextCursors, hasMore, syncedAt };
  } catch (error) {
    const message = error instanceof Error ? error.message : "Shopify PostgreSQL sync failed";
    await dbQuery(
      `UPDATE sync_runs
       SET status = 'failed', cursor_state = $2::jsonb, record_counts = $3::jsonb, error_message = $4, finished_at = NOW()
       WHERE id = $1`,
      [runId, JSON.stringify(nextCursors), JSON.stringify(counts), message],
    );
    throw error;
  }
}
