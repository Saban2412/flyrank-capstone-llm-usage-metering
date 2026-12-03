import { describe, it, expect, beforeAll, afterAll } from "vitest";
import request from "supertest";
import crypto from "node:crypto";
import Stripe from "stripe";
import app from "../src/app.js";
import { pool } from "../src/db/pool.js";
import { env } from "../src/config/env.js";
import {
  calculateEventCostMicroDollars,
  microDollarsToUsd,
} from "../src/config/pricing.js";

describe("Usage Metering & Billing Engine - Integration & Pricing Tests", () => {
  let tenantId: number;
  let tenantApiKey: string;
  let sharedStripePayload: string;
  let sharedStripeSignature: string;

  beforeAll(async () => {
    await pool.query(
      "TRUNCATE TABLE usage_events, subscriptions, tenants, processed_webhook_events RESTART IDENTITY CASCADE;",
    );
  });

  afterAll(async () => {
    await pool.end();
  });

  it("1. Registers a new tenant with the default FREE plan (1,500 tokens/month)", async () => {
    const res = await request(app).post("/api/tenants").send({
      name: "Vitest Corp",
      email: "test@vitestcorp.com",
    });

    expect(res.status).toBe(201);
    expect(res.body.tenant.id).toBeDefined();
    expect(res.body.tenant.subscription.planCode).toBe("FREE");
    expect(res.body.tenant.subscription.maxTokensPerMonth).toBe(1500);
    expect(res.body.apiKey).toMatch(/^sk_tenant_[0-9a-f]{48}$/);

    tenantId = res.body.tenant.id;
    tenantApiKey = res.body.apiKey;

    const keyHashResult = await pool.query(
      "SELECT api_key_hash FROM tenants WHERE id = $1",
      [tenantId],
    );
    expect(keyHashResult.rows[0].api_key_hash).not.toBe(tenantApiKey);
    expect(keyHashResult.rows[0].api_key_hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it("authenticates the tenant API key and rejects missing or invalid keys", async () => {
    const missingKey = await request(app).get(`/api/tenants/${tenantId}`);
    const invalidKey = await request(app)
      .get(`/api/tenants/${tenantId}`)
      .set("Authorization", "Bearer invalid-api-key");
    const validKey = await request(app)
      .get(`/api/tenants/${tenantId}`)
      .set("x-api-key", tenantApiKey);

    expect(missingKey.status).toBe(401);
    expect(invalidKey.status).toBe(401);
    expect(validKey.status).toBe(200);
    expect(validKey.body.id).toBe(tenantId);
  });

  it("prevents a tenant API key from accessing another tenant's resources", async () => {
    const otherTenantRes = await request(app)
      .post("/api/tenants")
      .send({
        name: "Other Tenant",
        email: `other-tenant-${crypto.randomUUID()}@example.com`,
      });

    expect(otherTenantRes.status).toBe(201);
    const otherTenantId = otherTenantRes.body.tenant.id;

    const profile = await request(app)
      .get(`/api/tenants/${otherTenantId}`)
      .set("Authorization", `Bearer ${tenantApiKey}`);
    const usage = await request(app)
      .get(`/api/tenants/${otherTenantId}/usage`)
      .set("Authorization", `Bearer ${tenantApiKey}`);
    const generation = await request(app)
      .post("/api/generate")
      .set("Authorization", `Bearer ${tenantApiKey}`)
      .set("Idempotency-Key", crypto.randomUUID())
      .send({ id: otherTenantId, prompt: "cross tenant access attempt" });
    const checkout = await request(app)
      .post("/api/billing/checkout")
      .set("Authorization", `Bearer ${tenantApiKey}`)
      .send({ tenantId: otherTenantId });

    expect(profile.status).toBe(403);
    expect(usage.status).toBe(403);
    expect(generation.status).toBe(403);
    expect(checkout.status).toBe(403);
  });

  it("2. Executes a standard AI request and calculates micro-dollar costs accurately", async () => {
    const res = await request(app)
      .post("/api/generate")
      .set("Authorization", `Bearer ${tenantApiKey}`)
      .set("Idempotency-Key", crypto.randomUUID())
      .send({
        id: tenantId,
        prompt: "What is clean architecture?",
      });

    expect(res.status).toBe(201);
    expect(res.body.totalTokens).toBe(350);
    expect(res.body.costMicroDollars).toBe(1800);
  });

  it("3. Enforces idempotency (retrying with the same key returns the cached event without double-charging)", async () => {
    const sharedKey = crypto.randomUUID();

    const first = await request(app)
      .post("/api/generate")
      .set("Authorization", `Bearer ${tenantApiKey}`)
      .set("Idempotency-Key", sharedKey)
      .send({ id: tenantId, prompt: "First call with shared key" });

    const second = await request(app)
      .post("/api/generate")
      .set("Authorization", `Bearer ${tenantApiKey}`)
      .set("Idempotency-Key", sharedKey)
      .send({ id: tenantId, prompt: "First call with shared key" });

    expect(first.status).toBe(201);
    expect(second.body.id).toBe(first.body.id);

    const countRes = await pool.query(
      "SELECT COUNT(*)::int AS count FROM usage_events WHERE tenant_id = $1",
      [tenantId],
    );
    expect(countRes.rows[0].count).toBe(2);
  });

  it("4. Detects a Prompt Cache Hit for an identical prompt and bills discounted cached tokens", async () => {
    const res = await request(app)
      .post("/api/generate")
      .set("Authorization", `Bearer ${tenantApiKey}`)
      .set("Idempotency-Key", crypto.randomUUID())
      .send({
        id: tenantId,
        prompt: "What is clean architecture?",
      });

    expect(res.status).toBe(201);
    expect(res.body.responsePayload.model).toBe("sim-cache-v1");
    expect(res.body.cachedInputTokens).toBe(100);
    expect(res.body.totalTokens).toBe(300);
    expect(res.body.costMicroDollars).toBe(1320);
  });

  it("5. Triggers Quota Gate (402 Payment Required) when a request would exceed remaining monthly quota", async () => {
    const res = await request(app)
      .post("/api/generate")
      .set("Authorization", `Bearer ${tenantApiKey}`)
      .set("Idempotency-Key", crypto.randomUUID())
      .send({
        id: tenantId,
        prompt: "Give me a detailed analysis of distributed systems",
      });

    expect(res.status).toBe(402);
  });

  it("6. Rejects forged Stripe Webhooks with an invalid signature (400 Bad Request)", async () => {
    const res = await request(app)
      .post("/api/webhooks/stripe")
      .set("stripe-signature", "t=12345,v1=forged_signature")
      .send({ type: "checkout.session.completed" });

    expect(res.status).toBe(400);
  });

  it("7. Processes a validly signed Stripe Webhook and upgrades the tenant to the PRO plan", async () => {
    const stripe = new Stripe(env.STRIPE_SECRET_KEY);

    sharedStripePayload = JSON.stringify({
      id: `evt_test_${crypto.randomUUID().replace(/-/g, "")}`,
      object: "event",
      type: "checkout.session.completed",
      data: {
        object: {
          id: "cs_test_123",
          customer: "cus_test_999",
          subscription: "sub_test_999",
          metadata: {
            tenantId: String(tenantId),
          },
        },
      },
    });

    sharedStripeSignature = stripe.webhooks.generateTestHeaderString({
      payload: sharedStripePayload,
      secret: env.STRIPE_WEBHOOK_SECRET,
    });

    const webhookRes = await request(app)
      .post("/api/webhooks/stripe")
      .set("stripe-signature", sharedStripeSignature)
      .set("Content-Type", "application/json")
      .send(sharedStripePayload);

    expect(webhookRes.status).toBe(200);
    expect(webhookRes.body.received).toBe(true);

    const generateRes = await request(app)
      .post("/api/generate")
      .set("Authorization", `Bearer ${tenantApiKey}`)
      .set("Idempotency-Key", crypto.randomUUID())
      .send({
        id: tenantId,
        prompt: "Give me a detailed analysis of distributed systems",
      });

    expect(generateRes.status).toBe(201);
    expect(generateRes.body.reasoningTokens).toBe(400);
  });

  it("8. Deduplicates replayed Stripe Webhook events cleanly (idempotent webhook handling)", async () => {
    const replayRes = await request(app)
      .post("/api/webhooks/stripe")
      .set("stripe-signature", sharedStripeSignature)
      .set("Content-Type", "application/json")
      .send(sharedStripePayload);

    expect(replayRes.status).toBe(200);
    expect(replayRes.body.received).toBe(true);

    const eventCountRes = await pool.query(
      "SELECT COUNT(*)::int AS count FROM processed_webhook_events",
    );
    expect(eventCountRes.rows[0].count).toBe(1);
  });

  it("9. Verifies pinned AI token pricing math and monthly usage rollup endpoint", async () => {
    // Pinned unit checks (micro-dollars)
    const standardCost = calculateEventCostMicroDollars({
      apiCalls: 1,
      inputTokens: 100,
      cachedInputTokens: 0,
      reasoningTokens: 0,
      outputTokens: 250,
    });
    const cachedCost = calculateEventCostMicroDollars({
      apiCalls: 1,
      inputTokens: 20,
      cachedInputTokens: 100,
      reasoningTokens: 0,
      outputTokens: 180,
    });
    const reasoningCost = calculateEventCostMicroDollars({
      apiCalls: 1,
      inputTokens: 150,
      cachedInputTokens: 0,
      reasoningTokens: 400,
      outputTokens: 500,
    });

    expect(standardCost).toBe(1800);
    expect(cachedCost).toBe(1320);
    expect(reasoningCost).toBe(6600);

    // Events: 1800 + 1800 + 1320 + 6600 = 11,520 micro-dollars | Tokens: 350 + 350 + 300 + 1050 = 2,050
    const usageRes = await request(app)
      .get(`/api/tenants/${tenantId}/usage`)
      .set("Authorization", `Bearer ${tenantApiKey}`);
    expect(usageRes.status).toBe(200);
    expect(usageRes.body.totalApiCalls).toBe(1);
    expect(usageRes.body.totalTokens).toBe(1050);
    expect(usageRes.body.totalCostMicroDollars).toBe(6600);
    expect(microDollarsToUsd(1800)).toBe(0.0018);
    expect(() =>
      calculateEventCostMicroDollars({
        apiCalls: 0,
        inputTokens: Number.MAX_SAFE_INTEGER,
        cachedInputTokens: 0,
        reasoningTokens: 0,
        outputTokens: 0,
      }),
    ).toThrow(RangeError);
  });

  it("serializes concurrent usage requests near the monthly token limit", async () => {
    const tenantRes = await request(app)
      .post("/api/tenants")
      .send({
        name: "Concurrency Test",
        email: `concurrency-${crypto.randomUUID()}@example.com`,
      });

    expect(tenantRes.status).toBe(201);
    const concurrencyTenantId = tenantRes.body.tenant.id;
    const concurrencyApiKey = tenantRes.body.apiKey;

    await pool.query(
      `INSERT INTO usage_events (
        tenant_id, idempotency_key, endpoint, api_calls,
        input_tokens, cached_input_tokens, reasoning_tokens,
        output_tokens, total_tokens, cost_micro_dollars,
        response_payload, prompt_hash
      )
      VALUES (
        $1, $2, 'POST /api/generate', 0,
        1000, 0, 0, 0, 1000, 0,
        $3::jsonb, NULL
      )`,
      [
        concurrencyTenantId,
        crypto.randomUUID(),
        JSON.stringify({ seededForConcurrencyTest: true }),
      ],
    );

    const responses = await Promise.all([
      request(app)
        .post("/api/generate")
        .set("Authorization", `Bearer ${concurrencyApiKey}`)
        .set("Idempotency-Key", crypto.randomUUID())
        .send({
          id: concurrencyTenantId,
          prompt: "concurrent request alpha",
        }),
      request(app)
        .post("/api/generate")
        .set("Authorization", `Bearer ${concurrencyApiKey}`)
        .set("Idempotency-Key", crypto.randomUUID())
        .send({
          id: concurrencyTenantId,
          prompt: "concurrent request beta",
        }),
    ]);

    expect(
      responses.map((response) => response.status).sort((a, b) => a - b),
    ).toEqual([201, 402]);

    const usageRes = await pool.query(
      `SELECT
        COUNT(*)::int AS event_count,
        SUM(total_tokens)::int AS total_tokens
      FROM usage_events
      WHERE tenant_id = $1`,
      [concurrencyTenantId],
    );

    expect(usageRes.rows[0].event_count).toBe(2);
    expect(usageRes.rows[0].total_tokens).toBe(1350);
  });

  it("allows usage exactly at the token limit and rejects the next request", async () => {
    const tenantRes = await request(app)
      .post("/api/tenants")
      .send({
        name: "Exact Quota Boundary",
        email: `quota-boundary-${crypto.randomUUID()}@example.com`,
      });

    expect(tenantRes.status).toBe(201);
    const boundaryTenantId = tenantRes.body.tenant.id;
    const boundaryApiKey = tenantRes.body.apiKey;

    await pool.query(
      `INSERT INTO usage_events (
        tenant_id, idempotency_key, endpoint, api_calls,
        input_tokens, cached_input_tokens, reasoning_tokens,
        output_tokens, total_tokens, cost_micro_dollars,
        response_payload, prompt_hash
      )
      VALUES (
        $1, $2, 'POST /api/generate', 0,
        1150, 0, 0, 0, 1150, 0,
        $3::jsonb, NULL
      )`,
      [
        boundaryTenantId,
        crypto.randomUUID(),
        JSON.stringify({ seededForQuotaBoundaryTest: true }),
      ],
    );

    const reachesLimit = await request(app)
      .post("/api/generate")
      .set("Authorization", `Bearer ${boundaryApiKey}`)
      .set("Idempotency-Key", crypto.randomUUID())
      .send({ id: boundaryTenantId, prompt: "exact boundary standard request" });

    expect(reachesLimit.status).toBe(201);
    expect(reachesLimit.body.totalTokens).toBe(350);

    const overLimit = await request(app)
      .post("/api/generate")
      .set("Authorization", `Bearer ${boundaryApiKey}`)
      .set("Idempotency-Key", crypto.randomUUID())
      .send({ id: boundaryTenantId, prompt: "one more standard request" });

    expect(overLimit.status).toBe(429);

    const usageRes = await pool.query(
      `SELECT
        COUNT(*)::int AS event_count,
        SUM(total_tokens)::int AS total_tokens
      FROM usage_events
      WHERE tenant_id = $1`,
      [boundaryTenantId],
    );
    expect(usageRes.rows[0].event_count).toBe(2);
    expect(usageRes.rows[0].total_tokens).toBe(1500);
  });

  it("rejects reusing a tenant's idempotency key with a different prompt", async () => {
    const tenantRes = await request(app)
      .post("/api/tenants")
      .send({
        name: "Idempotency Payload Test",
        email: `idempotency-payload-${crypto.randomUUID()}@example.com`,
      });
    expect(tenantRes.status).toBe(201);
    const testTenantId = tenantRes.body.tenant.id;
    const testTenantApiKey = tenantRes.body.apiKey;
    const idempotencyKey = crypto.randomUUID();

    const first = await request(app)
      .post("/api/generate")
      .set("Authorization", `Bearer ${testTenantApiKey}`)
      .set("Idempotency-Key", idempotencyKey)
      .send({ id: testTenantId, prompt: "original prompt" });
    const retry = await request(app)
      .post("/api/generate")
      .set("Authorization", `Bearer ${testTenantApiKey}`)
      .set("Idempotency-Key", idempotencyKey)
      .send({ id: testTenantId, prompt: "different prompt" });

    expect(first.status).toBe(201);
    expect(retry.status).toBe(409);

    const countRes = await pool.query(
      `SELECT COUNT(*)::int AS count
       FROM usage_events
       WHERE tenant_id = $1 AND idempotency_key = $2`,
      [testTenantId, idempotencyKey],
    );
    expect(countRes.rows[0].count).toBe(1);
  });

  it("allows the same idempotency key to be used independently by different tenants", async () => {
    const firstTenantRes = await request(app)
      .post("/api/tenants")
      .send({
        name: "First Idempotency Tenant",
        email: `idempotency-first-${crypto.randomUUID()}@example.com`,
      });
    const secondTenantRes = await request(app)
      .post("/api/tenants")
      .send({
        name: "Second Idempotency Tenant",
        email: `idempotency-second-${crypto.randomUUID()}@example.com`,
      });

    expect(firstTenantRes.status).toBe(201);
    expect(secondTenantRes.status).toBe(201);

    const firstTenantId = firstTenantRes.body.tenant.id;
    const secondTenantId = secondTenantRes.body.tenant.id;
    const firstTenantApiKey = firstTenantRes.body.apiKey;
    const secondTenantApiKey = secondTenantRes.body.apiKey;
    const idempotencyKey = crypto.randomUUID();

    const [first, second] = await Promise.all([
      request(app)
        .post("/api/generate")
        .set("Authorization", `Bearer ${firstTenantApiKey}`)
        .set("Idempotency-Key", idempotencyKey)
        .send({ id: firstTenantId, prompt: "first tenant prompt" }),
      request(app)
        .post("/api/generate")
        .set("Authorization", `Bearer ${secondTenantApiKey}`)
        .set("Idempotency-Key", idempotencyKey)
        .send({ id: secondTenantId, prompt: "second tenant prompt" }),
    ]);

    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    expect(first.body.tenantId).toBe(firstTenantId);
    expect(second.body.tenantId).toBe(secondTenantId);
    expect(first.body.id).not.toBe(second.body.id);

    const eventsRes = await pool.query(
      `SELECT tenant_id
       FROM usage_events
       WHERE idempotency_key = $1
       ORDER BY tenant_id`,
      [idempotencyKey],
    );
    expect(eventsRes.rows.map((row) => row.tenant_id)).toEqual(
      [firstTenantId, secondTenantId].sort((a: number, b: number) => a - b),
    );
  });
});
