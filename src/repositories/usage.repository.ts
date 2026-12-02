import { pool } from "../db/pool.js";
import type { Pool, PoolClient } from "pg";
import {
  UsageEvent,
  PeriodUsageSummary,
  CreateUsageEventInput,
} from "../types/billing.js";

function mapToSafeInteger(value: number | string, field: string): number {
  const amount = Number(value);
  if (!Number.isSafeInteger(amount)) {
    throw new RangeError(
      `Database value for ${field} exceeds JavaScript's safe integer range.`,
    );
  }
  return amount;
}

function mapRowsToUsageEvent(row: any): UsageEvent {
  return {
    id: Number(row.id),
    tenantId: Number(row.tenant_id),
    idempotencyKey: row.idempotency_key,
    endpoint: row.endpoint,
    apiCalls: Number(row.api_calls),
    inputTokens: Number(row.input_tokens),
    cachedInputTokens: Number(row.cached_input_tokens),
    reasoningTokens: Number(row.reasoning_tokens),
    outputTokens: Number(row.output_tokens),
    totalTokens: Number(row.total_tokens),
    costMicroDollars: mapToSafeInteger(
      row.cost_micro_dollars,
      "cost_micro_dollars",
    ),
    responsePayload: row.response_payload,
    recordedAt: row.recorded_at,
    promptHash: row.prompt_hash,
  };
}
function mapRowsToPeriodUsageSummary(row: any): PeriodUsageSummary {
  return {
    totalApiCalls: Number(row.total_api_calls),
    totalInputTokens: Number(row.total_input_tokens),
    totalCachedInputTokens: Number(row.total_cached_input_tokens),
    totalReasoningTokens: Number(row.total_reasoning_tokens),
    totalOutputTokens: Number(row.total_output_tokens),
    totalTokens: Number(row.total_tokens),
    totalCostMicroDollars: mapToSafeInteger(
      row.total_cost_micro_dollars,
      "total_cost_micro_dollars",
    ),
  };
}

export class UsageRepository {
  async findByTenantAndIdempotencyKey(
    idempotencyKey: string,
    tenantId: number,
    db: Pool | PoolClient = pool,
  ): Promise<UsageEvent | undefined> {
    const eventRes = await db.query(
      `SELECT * FROM usage_events WHERE idempotency_key = $1 AND tenant_id = $2`,
      [idempotencyKey, tenantId],
    );
    if (eventRes.rows.length === 0) return undefined;
    return mapRowsToUsageEvent(eventRes.rows[0]);
  }
  async getPeriodUsageSummary(
    tenantId: number,
    periodStart: Date,
    periodEnd: Date,
    db: Pool | PoolClient = pool,
  ): Promise<PeriodUsageSummary> {
    const usageRes = await db.query(
      `SELECT 
      COALESCE(SUM(api_calls), 0) AS total_api_calls,
      COALESCE(SUM(input_tokens), 0) AS total_input_tokens,
      COALESCE(SUM(cached_input_tokens), 0) AS total_cached_input_tokens,
      COALESCE(SUM(reasoning_tokens), 0) AS total_reasoning_tokens,
      COALESCE(SUM(output_tokens), 0) AS total_output_tokens,
      COALESCE(SUM(total_tokens), 0) AS total_tokens,
      COALESCE(SUM(cost_micro_dollars), 0) AS total_cost_micro_dollars
   FROM usage_events
   WHERE tenant_id = $1
     AND recorded_at >= $2
     AND recorded_at < $3;`,
      [tenantId, periodStart, periodEnd],
    );

    const usage = mapRowsToPeriodUsageSummary(usageRes.rows[0]);
    return usage;
  }
  async findByTenantId(tenantId: number): Promise<UsageEvent[]> {
    const result = await pool.query(
      `SELECT * FROM usage_events WHERE tenant_id = $1 ORDER BY recorded_at ASC`,
      [tenantId],
    );
    return result.rows.map(mapRowsToUsageEvent);
  }
  async findByPromptHash(
    tenantId: number,
    promptHash: string,
    db: Pool | PoolClient = pool,
  ): Promise<boolean> {
    const result = await db.query(
      `SELECT 1 FROM usage_events WHERE tenant_id = $1 AND prompt_hash = $2 LIMIT 1`,
      [tenantId, promptHash],
    );
    if (result.rows.length === 0) return false;
    return true;
  }

  // nova metoda createUsageEvent sa zakljucavanjem
  async createUsageEvent(
    data: CreateUsageEventInput,
    client: PoolClient,
  ): Promise<UsageEvent> {
    const result = await client.query(
      `
        INSERT INTO usage_events (tenant_id, idempotency_key, endpoint, api_calls, input_tokens, cached_input_tokens, reasoning_tokens, output_tokens, total_tokens, cost_micro_dollars, response_payload,prompt_hash)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) 
        ON CONFLICT (tenant_id, idempotency_key) DO NOTHING
        RETURNING *`,
      [
        data.tenantId,
        data.idempotencyKey,
        data.endpoint,
        data.apiCalls,
        data.inputTokens,
        data.cachedInputTokens,
        data.reasoningTokens,
        data.outputTokens,
        data.totalTokens,
        data.costMicroDollars,
        data.responsePayload,
        data.promptHash,
      ],
    );
    if (result.rows.length === 0) {
      const existingEvent = await this.findByTenantAndIdempotencyKey(
        data.idempotencyKey,
        data.tenantId,
        client,
      );
      if (!existingEvent) {
        throw new Error("Usage event was not found after idempotency conflict");
      }
      return existingEvent;
    }

    return mapRowsToUsageEvent(result.rows[0]);
  }
}
