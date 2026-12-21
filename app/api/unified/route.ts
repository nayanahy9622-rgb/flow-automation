import { NextResponse } from "next/server";
import { dbQuery, isDatabaseConfigured } from "@/lib/db";
import { listRecords, workspace } from "@/lib/runtimeStore";
import { summarizeRecords } from "@/lib/unified";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const owner = await workspace().catch(() => null);
  if (!owner) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  const records = await listRecords(owner);
  const byProvider = records.reduce<Record<string, number>>((out, record) => {
    out[record.provider] = (out[record.provider] || 0) + 1;
    return out;
  }, {});
  const latest = records.reduce<number | null>(
    (value, record) => (value === null ? record.syncedAt : Math.max(value, record.syncedAt)),
    null,
  );

  if (isDatabaseConfigured()) {
    const [countsRes, runsRes] = await Promise.all([
      dbQuery<{ table_name: string; row_count: string }>(
        `SELECT 'products' AS table_name, COUNT(*)::text AS row_count FROM products WHERE workspace_id = $1
         UNION ALL SELECT 'product_variants', COUNT(*)::text FROM product_variants WHERE workspace_id = $1
         UNION ALL SELECT 'orders', COUNT(*)::text FROM orders WHERE workspace_id = $1
         UNION ALL SELECT 'order_line_items', COUNT(*)::text FROM order_line_items WHERE workspace_id = $1
         UNION ALL SELECT 'locations', COUNT(*)::text FROM locations WHERE workspace_id = $1
         UNION ALL SELECT 'inventory_items', COUNT(*)::text FROM inventory_items WHERE workspace_id = $1
         UNION ALL SELECT 'inventory_levels', COUNT(*)::text FROM inventory_levels WHERE workspace_id = $1`,
        [owner],
      ),
      dbQuery(
        `SELECT id, provider, resource, status, cursor_state, record_counts, error_message, started_at, finished_at
         FROM sync_runs WHERE workspace_id = $1 ORDER BY started_at DESC LIMIT 20`,
        [owner],
      ),
    ]);

    const normalizedCounts = Object.fromEntries(countsRes.rows.map((r) => [r.table_name, Number(r.row_count)]));
    return NextResponse.json(
      {
        ok: true,
        storage: "postgres",
        records,
        normalizedCounts,
        recentSyncRuns: runsRes.rows,
        summary: { total: records.length, byType: summarizeRecords(records), byProvider, latestSyncedAt: latest },
      },
      { headers: { "cache-control": "no-store" } },
    );
  }

  return NextResponse.json(
    {
      ok: true,
      storage: "local_dev_ephemeral",
      records,
      summary: { total: records.length, byType: summarizeRecords(records), byProvider, latestSyncedAt: latest },
    },
    { headers: { "cache-control": "no-store" } },
  );
}
