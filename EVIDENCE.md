# Definition of Done — Verification Evidence

Every requirement from Section 6 of the Capstone Brief is verified below with direct test outputs and system transcripts.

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

---

## COST CALCULATION

### [x] Monthly usage rolls up into a cost figure per tenant.

### [x] AI token pricing handles cached input tokens, reasoning tokens, and output pricing correctly.

### [x] Pricing constants are pinned and covered by tests.

**Proof (Vitest Integration Tests #2, #4, and #9):**

- Test outputs:
  - `✓ 2. Executes a standard AI request and calculates micro-dollar costs accurately`
  - `✓ 4. Detects a Prompt Cache Hit for an identical prompt and bills discounted cached tokens 34ms`
  - `✓ 9. Verifies pinned AI token pricing math and monthly usage rollup endpoint 40ms`
- Pinned Math Verified (micro-dollars; `$1 = 1,000,000`):
  - Standard request (`100` input, `250` output, `1` call) = `1,800` micro-dollars (`$0.0018`).
  - Cached prompt hit (`20` input, `100` cached input, `180` output, `1` call) = `1,320` micro-dollars (`$0.00132`).
  - Reasoning request (`150` input, `400` reasoning, `500` output, `1` call) = `6,600` micro-dollars (`$0.0066`).
  - Pricing rejects calculated results outside JavaScript's safe-integer range using `Number.isSafeInteger`.
  - `GET /api/tenants/:id/usage` aggregates `COALESCE(SUM(...), 0)` within `[current_period_start, current_period_end)`.

---

## STRIPE INTEGRATION

### [x] Subscription checkout works end-to-end in Stripe test mode.

### [x] Webhooks verify signatures, ignore duplicate events, and update tenant plan/status.

**Proof (Vitest Integration Tests #6, #7, and #8 + Live Stripe CLI Sandbox Forwarding):**

- Test outputs:
  - `✓ 6. Rejects forged Stripe Webhooks with an invalid signature (400 Bad Request) 19ms`
  - `✓ 7. Processes a validly signed Stripe Webhook and upgrades the tenant to the PRO plan 97ms`
  - `✓ 8. Deduplicates replayed Stripe Webhook events cleanly (idempotent webhook handling) 18ms`
- Live Stripe CLI Transcript:
  - `--> checkout.session.completed [evt_...]`
  - `<-- [200] POST http://api:3000/api/webhooks/stripe [evt_...]`
- Mechanism: `/api/webhooks/stripe` is mounted before `express.json()` using `express.raw({ type: "application/json" })`. Signatures are verified with `stripe.webhooks.constructEvent()`, and event IDs are recorded inside an ACID transaction in `processed_webhook_events` (`ON CONFLICT DO NOTHING`) to ignore duplicate replays.

---

## DATA MODEL, TESTS & DOCUMENTATION

### [x] Usage and idempotency queries are scoped by tenant ID; authentication/authorization is not implemented yet.

### [x] Tests cover: same-tenant idempotency, payload mismatch, cross-tenant key reuse, quota boundary cases, cost calculations, and webhook handling.

### [x] README + architecture diagram + setup instructions; submission-pack files present.

**Proof (Full Test Suite Run):**

- `Test Files  1 passed (1)`
- `Tests  12 passed (12)`
