# Definition of Done — Verification Evidence

This document records the current prototype's tested behavior and known gaps. A passing test establishes only the scenario it exercises; it does not imply production readiness or complete Stripe lifecycle support.

---

## METERING

### [x] A billable action creates exactly one usage event, even under retries — deduplicated by idempotency key.

### [x] A test proves double-counting cannot happen.

**Proof (Vitest Integration Test #3):**

- Test output: `✓ 3. Enforces idempotency (retrying with the same key returns the cached event without double-charging) 42ms`
- Mechanism: `usage_events` enforces `UNIQUE (tenant_id, idempotency_key)`. Inside the quota transaction, `BillingService.createUsageEvent` looks up the key for that tenant and compares the stored prompt hash with the retry. A matching request returns the original event; a different prompt returns `409 Conflict`. Migrations 007 and 008 replace the former global uniqueness constraint with tenant-scoped uniqueness.
- Database verification: `SELECT COUNT(*) FROM usage_events WHERE tenant_id = $1` after two identical requests with the same `Idempotency-Key` returns `2` (1 from Test #2 + 1 from Test #3), confirming zero duplicate rows.
- Additional integration tests verify that reusing a key with a different prompt is rejected and that two tenants can independently use the same key.

---

## QUOTAS

### [x] Usage is checked against the tenant's plan; requests over the limit are rejected.

### [x] Responses carry the correct status codes (429/402) and a message explaining why.

**Proof (Vitest Integration Test #5):**

- Test output: `✓ 5. Triggers Quota Gate (402 Payment Required) when a request would exceed remaining monthly quota 33ms`
- Mechanism:
  - Quota Gate 1 (`429 Too Many Requests`): Triggered if `currentUsage >= planLimit` before execution.
  - Quota Gate 2 (`402 Payment Required`): Triggered if `currentUsage + requestedTokens > planLimit`, returning a structured JSON error explaining that the request exceeds remaining monthly quota and requires upgrading to `PRO`.
- **Concurrent near-limit scenario:** Seeded usage is 1,000 tokens with a FREE limit of 1,500. Two simultaneous 350-token requests yield one `201` and one `402`; the database contains two rows including the seed and totals 1,350 tokens.
- **Exact boundary scenario:** Seeded usage is 1,150 tokens; a 350-token request succeeds at exactly 1,500. The next request receives `429`, and persisted usage remains 1,500.

---

## COST CALCULATION

### [x] Monthly usage rolls up into a cost figure per tenant.

### [x] AI token pricing handles cached input tokens, reasoning tokens, and output pricing correctly.

### [x] Pricing constants are pinned and covered by tests.

**Proof (Vitest Integration Tests #2, #4, and #9):**

- Test outputs:
  - `✓ 2. Executes a standard AI request and calculates micro-dollar costs accurately`
  - `✓ 4. Detects a Prompt Cache Hit for an identical prompt and bills discounted cached tokens`
  - `✓ 9. Verifies pinned AI token pricing math and monthly usage rollup endpoint`
- Pinned Math Verified (micro-dollars; `$1 = 1,000,000`):
  - Standard request (`100` input, `250` output, `1` call) = `1,800` micro-dollars (`$0.0018`).
  - Cached prompt hit (`20` input, `100` cached input, `180` output, `1` call) = `1,320` micro-dollars (`$0.00132`).
  - Reasoning request (`150` input, `400` reasoning, `500` output, `1` call) = `6,600` micro-dollars (`$0.0066`).
  - Pricing rejects calculated results outside JavaScript's safe-integer range using `Number.isSafeInteger`.
  - `GET /api/tenants/:id/usage` aggregates `COALESCE(SUM(...), 0)` within `[current_period_start, current_period_end)`.
- PostgreSQL `BIGINT` stores integer values exactly. The TypeScript application maps cost values into JavaScript `number` only after `Number.isSafeInteger` validation; the supported exact application range is narrower than PostgreSQL's full `BIGINT` range.

---

## PROMPT CACHE

- The cache hashes prompt text after trimming whitespace and lowercasing.
- The identical-prompt test verifies a hash match and discounted simulator token breakdown.
- This is exact normalized-text matching, not semantic similarity; paraphrases do not match, and the prototype does not cache or replay a real LLM response.

---

## API KEY AUTHENTICATION & TENANT ISOLATION

- Tenant creation returns a random API key once; the integration test checks that the database stores a 64-character SHA-256 hash rather than the raw key.
- Protected routes reject a missing or invalid key with `401`, accept the correct tenant key, and deny cross-tenant profile, usage, generation, and checkout requests with `403`.
- The tenant-list endpoint is not exposed. Plan lookup and tenant creation remain public onboarding endpoints.
- This is tenant-scoped API key authentication. Individual user accounts, roles, key rotation/revocation, registration rate limits, and database row-level security are not implemented.

---

## STRIPE INTEGRATION

### [x] Signed Stripe webhook verification and selected subscription transitions are tested.

### [ ] Full checkout and recurring subscription lifecycle are not covered by the automated integration suite.

**Proof (Vitest integration tests):**

- A forged signature returns `400`; a test-signed `checkout.session.completed` event changes the tenant to PRO; replaying the event does not create another processed-event row.
- Mechanism: `/api/webhooks/stripe` is mounted before `express.json()` using `express.raw({ type: "application/json" })`. Signatures are verified with `stripe.webhooks.constructEvent()`, and event IDs are recorded inside an ACID transaction in `processed_webhook_events` (`ON CONFLICT DO NOTHING`) to ignore duplicate replays.
- Checkout session creation calls Stripe, but automated tests do not complete an external checkout/payment. Renewal (`invoice.paid`), `PAST_DUE`, general status/period synchronization, and proration are not implemented.

---

## DATA MODEL, TESTS & DOCUMENTATION

### [x] Usage and idempotency queries are scoped by tenant ID; protected API routes enforce tenant API-key identity.

### [x] Tests cover: API key access, tenant isolation, idempotency retry and mismatch, same key across tenants, concurrent quota requests, exact quota boundary, pricing, and selected webhook cases.

### [x] README + architecture diagram + setup instructions; submission-pack files present.

**Latest local verification (December 3, 2026):**

- `npm run build` — passed.
- `npm test` — passed against the configured local PostgreSQL database:
- `Test Files  1 passed (1)`
- `Tests  15 passed (15)`

The integration test setup truncates its database tables. These results are local test evidence, not a production-scale load test or a live recurring billing evaluation.
