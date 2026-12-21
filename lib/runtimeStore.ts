import { randomBytes } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { getCurrentUser, workspaceKeyForUser } from "@/lib/authStore";
import { decryptJson, encryptJson } from "./crypto";
import { dbQuery, ensureWorkspaceRow, isDatabaseConfigured } from "./db";

export type CanonicalRecord = {
  id: string;
  workspaceId: string;
  provider: string;
  sourceId: string;
  type: "order" | "customer" | "product" | "inventory" | "payment" | "shipment" | "event";
  data: Record<string, unknown>;
  syncedAt: number;
};

export type Execution = {
  id: string;
  workspaceId: string;
  workflowId: string;
  status: "queued" | "running" | "waiting_approval" | "succeeded" | "failed" | "dead_letter";
  trigger: string;
  action: string;
  attempts: number;
  maxAttempts: number;
  idempotencyKey: string;
  error?: string;
  createdAt: number;
  updatedAt: number;
  approvalId?: string;
};

export type Approval = {
  id: string;
  workspaceId: string;
  executionId: string;
  status: "pending" | "approved" | "rejected";
  reason: string;
  createdAt: number;
  resolvedAt?: number;
};

export type Audit = {
  id: string;
  workspaceId: string;
  type: string;
  actor: string;
  entityId: string;
  details: Record<string, unknown>;
  createdAt: number;
};

type State = {
  records: CanonicalRecord[];
  executions: Execution[];
  approvals: Approval[];
  audits: Audit[];
  keys: string[];
};

const runtimeFile = () =>
  path.join(process.env.NODE_ENV === "production" ? os.tmpdir() : process.cwd(), ".tentran", "runtime.json");

function load(): State {
  try {
    const file = runtimeFile();
    if (!fs.existsSync(file)) return { records: [], executions: [], approvals: [], audits: [], keys: [] };
    return decryptJson<State>(fs.readFileSync(file, "utf8"));
  } catch {
    return { records: [], executions: [], approvals: [], audits: [], keys: [] };
  }
}

function save(state: State) {
  const file = runtimeFile();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, encryptJson(state), { mode: 0o600 });
}

export async function workspace(): Promise<string> {
  const user = await getCurrentUser();
  if (!user) throw new Error("unauthorized");
  return workspaceKeyForUser(user.id);
}

export async function addRecords(w: string, records: CanonicalRecord[]): Promise<number> {
  if (isDatabaseConfigured()) {
    await ensureWorkspaceRow(w);
    for (const record of records) {
      await dbQuery(
        `INSERT INTO raw_records (workspace_id, provider, stream, external_id, payload, synced_at)
         VALUES ($1, $2, $3, $4, $5::jsonb, to_timestamp($6 / 1000.0))
         ON CONFLICT (workspace_id, provider, stream, external_id)
         DO UPDATE SET payload = EXCLUDED.payload, synced_at = EXCLUDED.synced_at`,
        [w, record.provider, record.type, record.sourceId, JSON.stringify(record.data), record.syncedAt],
      );
    }
    return records.length;
  }

  const s = load();
  s.records = s.records.filter(
    (r) =>
      r.workspaceId !== w ||
      !records.some((n) => n.provider === r.provider && n.type === r.type && n.sourceId === r.sourceId),
  );
  s.records.push(...records);
  save(s);
  return records.length;
}

export async function listRecords(w: string): Promise<CanonicalRecord[]> {
  if (isDatabaseConfigured()) {
    const res = await dbQuery<{
      provider: string;
      stream: string;
      external_id: string;
      payload: Record<string, unknown>;
      synced_at: Date;
    }>(
      `SELECT provider, stream, external_id, payload, synced_at
       FROM raw_records WHERE workspace_id = $1 ORDER BY synced_at DESC LIMIT 500`,
      [w],
    );
    return res.rows.map((row) => ({
      id: `${row.provider}:${row.stream}:${row.external_id}`,
      workspaceId: w,
      provider: row.provider,
      sourceId: row.external_id,
      type: (row.stream as CanonicalRecord["type"]) || "event",
      data: row.payload || {},
      syncedAt: new Date(row.synced_at).getTime(),
    }));
  }
  return load().records.filter((r) => r.workspaceId === w);
}

export async function queueExecution(
  w: string,
  input: Pick<Execution, "workflowId" | "trigger" | "action">,
): Promise<Execution> {
  const s = load();
  const now = Date.now();
  const idempotencyKey = `${input.workflowId}:${input.trigger}:${input.action}`;
  const prior = s.executions.find((e) => e.workspaceId === w && e.idempotencyKey === idempotencyKey && e.status !== "failed");
  if (prior) return prior;
  const execution: Execution = {
    id: randomBytes(12).toString("hex"),
    workspaceId: w,
    ...input,
    status: "queued",
    attempts: 0,
    maxAttempts: 3,
    idempotencyKey,
    createdAt: now,
    updatedAt: now,
  };
  s.executions.push(execution);
  s.audits.push({
    id: randomBytes(8).toString("hex"),
    workspaceId: w,
    type: "execution.queued",
    actor: "system",
    entityId: execution.id,
    details: { trigger: input.trigger },
    createdAt: now,
  });
  save(s);
  return execution;
}

export async function listExecutions(w: string): Promise<Execution[]> {
  return load()
    .executions.filter((e) => e.workspaceId === w)
    .sort((a, b) => b.updatedAt - a.updatedAt);
}

export async function retryExecution(w: string, id: string): Promise<Execution> {
  const s = load();
  const e = s.executions.find((x) => x.workspaceId === w && x.id === id);
  if (!e) throw new Error("execution_not_found");
  if (e.status !== "failed" && e.status !== "dead_letter") throw new Error("execution_not_retryable");
  e.status = "queued";
  e.attempts = 0;
  e.error = undefined;
  e.updatedAt = Date.now();
  s.audits.push({
    id: randomBytes(8).toString("hex"),
    workspaceId: w,
    type: "execution.retried",
    actor: "owner",
    entityId: id,
    details: {},
    createdAt: Date.now(),
  });
  save(s);
  return e;
}

export async function approveExecution(w: string, id: string, approved: boolean): Promise<Execution> {
  const s = load();
  const e = s.executions.find((x) => x.workspaceId === w && x.id === id);
  if (!e) throw new Error("execution_not_found");
  const a = s.approvals.find((x) => x.executionId === id && x.workspaceId === w);
  if (!a) throw new Error("approval_not_found");
  a.status = approved ? "approved" : "rejected";
  a.resolvedAt = Date.now();
  e.status = approved ? "queued" : "failed";
  e.updatedAt = Date.now();
  e.error = approved ? undefined : "Rejected by owner";
  s.audits.push({
    id: randomBytes(8).toString("hex"),
    workspaceId: w,
    type: approved ? "approval.approved" : "approval.rejected",
    actor: "owner",
    entityId: id,
    details: {},
    createdAt: Date.now(),
  });
  save(s);
  return e;
}

export async function requireApproval(w: string, e: Execution, reason: string): Promise<Approval> {
  const s = load();
  const approval: Approval = {
    id: randomBytes(12).toString("hex"),
    workspaceId: w,
    executionId: e.id,
    status: "pending",
    reason,
    createdAt: Date.now(),
  };
  e.status = "waiting_approval";
  e.approvalId = approval.id;
  e.updatedAt = Date.now();
  s.approvals.push(approval);
  save(s);
  return approval;
}

export async function audit(
  w: string,
  type: string,
  entityId: string,
  details: Record<string, unknown>,
  actor = "system",
): Promise<void> {
  const id = randomBytes(8).toString("hex");
  const createdAt = Date.now();
  if (isDatabaseConfigured()) {
    await ensureWorkspaceRow(w);
    await dbQuery(
      `INSERT INTO audit_logs (id, workspace_id, event_type, actor, entity_id, details, created_at)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb, to_timestamp($7 / 1000.0))`,
      [id, w, type, actor, entityId, JSON.stringify(details), createdAt],
    );
    return;
  }
  const s = load();
  s.audits.push({ id, workspaceId: w, type, actor, entityId, details, createdAt });
  save(s);
}

export async function listAudits(w: string): Promise<Audit[]> {
  if (isDatabaseConfigured()) {
    const res = await dbQuery<{
      id: string;
      event_type: string;
      actor: string;
      entity_id: string;
      details: Record<string, unknown>;
      created_at: Date;
    }>(
      `SELECT id, event_type, actor, entity_id, details, created_at
       FROM audit_logs WHERE workspace_id = $1 ORDER BY created_at DESC LIMIT 200`,
      [w],
    );
    return res.rows.map((row) => ({
      id: row.id,
      workspaceId: w,
      type: row.event_type,
      actor: row.actor,
      entityId: row.entity_id,
      details: row.details || {},
      createdAt: new Date(row.created_at).getTime(),
    }));
  }
  return load()
    .audits.filter((a) => a.workspaceId === w)
    .sort((a, b) => b.createdAt - a.createdAt);
}

export async function listApprovals(w: string): Promise<Approval[]> {
  return load()
    .approvals.filter((a) => a.workspaceId === w)
    .sort((a, b) => b.createdAt - a.createdAt);
}
