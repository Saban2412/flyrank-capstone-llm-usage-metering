# Usage Metering & Billing Engine

A prototype multi-tenant usage metering, quota enforcement, and subscription billing engine built with **TypeScript**, **Node.js**, **Express**, **PostgreSQL**, and **Stripe (Sandbox/Test Mode)**.

The prototype demonstrates tenant-scoped idempotency, transaction-based quota enforcement, integer micro-dollar accounting, exact-normalized-prompt cache detection, API-key access checks, and signed Stripe webhooks. It is not a production-ready billing platform.

---

## Architecture Overview

The Express API validates requests at the controller boundary, delegates billing
and Stripe operations to services, and reads or writes PostgreSQL through
repositories. Database schema and seed data are managed by sequential SQL
migrations. Stripe webhooks are parsed as raw request bodies so their signatures
can be verified.

```text
+--------+     POST /api/generate (Idempotency-Key)      +-------------------+
| Client | --------------------------------------------> |  Express API      |
+--------+                                               |  (Layered Arch)   |
     |                                                   +-------------------+
     |                                                     |       |       |
     |  1. Deduplicate by Idempotency-Key -----------------+       |       |
     |  2. Check Quota Gate (429 / 402) ---------------------------+       |
     |  3. Check Exact-Prompt Hash & Compute Micro-Dollars -------+       |
     |                                                             v       |
     |                                                   +-------------------+
     |                                                   |    PostgreSQL     |
     |                                                   | (ACID + Indexes)  |
     |                                                   +-------------------+
     |                                                             ^
     |  POST /api/billing/checkout                                 |
     +-----------------------------> +----------------+            |
                                     | Stripe Sandbox |            |
                                     +----------------+            |
                                             |                     |
                                             | Signed Webhook      |
                                             | (express.raw())     |
                                             +---------------------+
```

### Layered Project Structure

- `src/routes/` & `src/controllers/`: HTTP boundary, API-key authorization, Zod input validation, and raw-body handling for Stripe signatures.
- `src/services/`: Business logic — idempotency gates, quota enforcement, LLM token simulation, Stripe Checkout & webhook handling.
- `src/repositories/`: Parameterized SQL queries and database row mapping. The billing service coordinates the quota transaction and asks the repository to lock the tenant subscription row.
- `src/config/`: Pinned pricing constants in micro-dollars (`1 USD = 1,000,000 micro-dollars`) and environment validation.
- `migrations/`: Sequential SQL schema and seed migrations tracked via `schema_migrations`.
- `tests/`: Automated Vitest + Supertest integration and pricing test suite.

The quota check and usage-event insert run in one PostgreSQL transaction. The
service coordinates the transaction because the quota decision spans usage
queries and event insertion; `SELECT ... FOR UPDATE` on the tenant's
subscription row serializes requests for that tenant. This keeps the current
prototype straightforward, though a dedicated Unit of Work abstraction could
move transaction coordination out of the service in a larger system.

---

## Quick Start

### Prerequisites

- Docker Engine/Desktop with Docker Compose v2
- Node.js 20+ and npm if you want to run the test suite from the host
- Stripe Sandbox credentials are needed only for a live Checkout walkthrough; they are not required for the automated tests

### 1. Configure Environment

```bash
cp .env.example .env
```

On Windows PowerShell, use `Copy-Item .env.example .env` instead. The example
Stripe values are placeholders that pass startup validation; replace them with
valid Sandbox credentials only when testing an actual Stripe Checkout. Do not
commit real credentials.

### 2. Start PostgreSQL and the API

```bash
docker compose up -d postgres api
```

The API container applies pending migrations and seeds the `FREE` and `PRO`
plans before starting the development server. Confirm startup and migration
completion with:

```bash
docker compose logs api
```

### 3. Run the Automated Integration Tests

```bash
docker compose exec api npm test
```

The tests use the PostgreSQL service and truncate tenant, subscription, usage,
and webhook-event tables before running, so they erase existing records in
those tables. Run them only against a disposable development/test database
(ideally before entering demo data). To run tests from the host instead, run
`npm ci` and `npm test`; `.env.example` configures the database host port as
`5436`.

### Optional: Run a Live Stripe Sandbox Checkout

Replace the Stripe placeholders in `.env` with valid Sandbox credentials and
authenticate the Stripe CLI, which stores its login under the ignored
`.stripe-config/` directory:

```bash
docker compose run --rm stripe-cli login
docker compose up -d stripe-cli
```

The CLI forwards `checkout.session.completed` events to the local webhook.
Starting `postgres` and `api` alone avoids requiring Stripe CLI authentication
when the goal is only to run the application and automated tests. Stop the
containers with `docker compose down`; this preserves the database volume.
---

## API Reference

| Name                                   | Method | Endpoint                 | Description                                                                                  |
| :------------------------------------- | :----- | :----------------------- | :------------------------------------------------------------------------------------------- |
| `create_tenant`                        | `POST` | `/api/tenants`           | Creates a tenant and subscription; `planCode` defaults to `FREE`.                            |
| `get_tenant_with_subscription_details` | `GET`  | `/api/tenants/:id`       | Gets the authenticated tenant's subscription details. Requires its API key.                  |
| `meter_generate`                       | `POST` | `/api/generate`          | Records usage. Requires the tenant API key, an `Idempotency-Key` UUID, and `{ id, prompt }`. |
| `usage_rollup`                         | `GET`  | `/api/tenants/:id/usage` | Returns the authenticated tenant's current-period usage. Requires its API key.               |
| `get_plans`                            | `GET`  | `/api/plans`             | Lists available subscription plans.                                                          |
| `stripe_checkout`                      | `POST` | `/api/billing/checkout`  | Creates a Stripe Checkout session; requires the tenant API key and a matching `tenantId`.    |
| `stripe_webhook`                       | `POST` | `/api/webhooks/stripe`   | Verifies and processes Stripe webhook events using the `stripe-signature` header.            |

`GET /api/plans` and `POST /api/tenants` are public onboarding endpoints. Tenant creation returns the API key once; save it securely because only its SHA-256 hash is stored. The former tenant-list endpoint is not exposed.

### Tenant isolation and API key limitations

Each tenant receives a random API key containing 192 random bits. The application stores its SHA-256 hash, uses that hash to resolve the authenticated tenant, and checks that the requested tenant ID matches the authenticated identity for profile, usage, generation, and checkout routes. Usage and idempotency queries are scoped by tenant ID.

This is a prototype credential model, not a full user-account system: API keys are tenant-wide, and key rotation/revocation, role-based access, registration rate limits, and database row-level security are not implemented. Public tenant creation can issue new tenant keys. These are known security limitations.

### AI Token Pricing Rules (Pinned Micro-Dollars)

One micro-dollar is `$0.000001`; therefore `$1.00 = 1,000,000` micro-dollars. Monetary values are stored in PostgreSQL `BIGINT` columns, which represent integers exactly. In TypeScript, the application uses integer arithmetic and checks `Number.isSafeInteger` when calculating costs and mapping amounts from PostgreSQL. This prevents fractional floating-point drift only while values fit JavaScript's safe integer range (`±(2^53 - 1)`); PostgreSQL `BIGINT` has a wider range, so the application deliberately rejects values outside JavaScript's safe range.

- **Base API Call:** `100` micro-dollars / call
- **Fresh Input Tokens:** `2` micro-dollars / token
- **Cached Input Tokens:** `1` micro-dollar / token (50% discount via per-tenant SHA-256 prompt cache)
- **Output Tokens:** `6` micro-dollars / token
- **Reasoning Tokens:** `8` micro-dollars / token

### Prompt cache behavior

This is an exact normalized-prompt lookup, not semantic caching. The application trims leading/trailing whitespace, lowercases the prompt, and computes its SHA-256 hash. Only prompts with the same normalized text match; paraphrases and semantically similar prompts do not. In this prototype the match changes the simulator's response and token pricing, but does not retrieve a previously generated LLM answer from a real cache.

### Idempotency behavior

The database enforces `UNIQUE (tenant_id, idempotency_key)`. Reusing a key for the same tenant and same normalized prompt returns the original usage event. Reusing it for a different prompt returns `409 Conflict`; a different tenant may independently use the same key.

### Subscription lifecycle and prototype limits

- Tenant creation starts a `FREE` subscription with `ACTIVE` status and a 30-day usage period.
- A successful Stripe Checkout completion webhook changes the plan to `PRO`, sets status to `ACTIVE`, and starts a new 30-day period.
- `customer.subscription.deleted` and a canceled `customer.subscription.updated` event switch the plan back to `FREE` and set status to `CANCELED`.
- Automatic renewals and `PAST_DUE` transitions are not implemented. The webhook handler does not process invoice payment events or synchronize general subscription status/period updates. Proration, invoice generation, refunds, and webhook retry/dead-letter handling are outside this prototype.

The integration tests exercise signed checkout-completion webhook handling with a generated test event; they do not prove a live Stripe renewal or a complete external checkout/payment lifecycle.

---

## Usage Examples

### 1. Create a Tenant (`FREE` Plan)

```bash
curl -X POST http://localhost:3000/api/tenants \
  -H "Content-Type: application/json" \
  -d '{
    "name": "Acme Corp",
    "email": "billing@acme.test"
  }'
```

#### Sample Response (201 Created):

```JSON
{
  "tenant": {
    "id": 2,
    "name": "Acme Corp",
    "email": "billing@acme.test",
    "createdAt": "2026-11-26T15:58:57.553Z",
    "subscription": {
      "id": 2,
      "planCode": "FREE",
      "planName": "Free Tier",
      "status": "ACTIVE",
      "maxTokensPerMonth": 1500,
      "maxApiCallsPerMonth": 10,
      "currentPeriodStart": "2026-11-26T15:58:57.553Z",
      "currentPeriodEnd": "2026-12-26T15:58:57.553Z"
    }
  },
  "apiKey": "sk_tenant_<returned-once>"
}
```

Store the returned API key securely. It cannot be retrieved from the database later.

### Meter a Billable Generation Request (with Idempotency Key)

```bash
curl -X POST http://localhost:3000/api/generate \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer YOUR_TENANT_API_KEY" \
  -H "Idempotency-Key: 22222222-2222-4222-8222-222222222226" \
  -d '{
    "id": 2,
    "prompt": "Summarize the quarterly financial report."
  }'
```

#### Sample Response (201 Created):

```JSON
{
    "id": 5,
    "tenantId": 2,
    "idempotencyKey": "22222222-2222-4222-8222-222222222226",
    "endpoint": "POST /api/generate",
    "apiCalls": 1,
    "inputTokens": 100,
    "cachedInputTokens": 0,
    "reasoningTokens": 0,
    "outputTokens": 250,
    "totalTokens": 350,
    "costMicroDollars": 1800,
    "responsePayload": {
        "model": "sim-standard-v1",
        "answer": "[STANDARD RESPONSE] this is a standard LLM answer."
    },
    "recordedAt": "2026-11-26T16:01:51.461Z"
}
```

### Exceed remaining monthly quota (by sending more requests)

#### Sample Response (402 Payment Required):

```JSON
{
    "error": "Request exceeds remaining monthly quota. Upgrade to PRO!"
}
```

### Upgrade to pro

The following is an optional manual Stripe Sandbox walkthrough, not an
automated test. It requires valid Stripe test credentials, a configured
recurring price, and a running Stripe webhook forwarder. The integration suite
tests generated signed webhook events, not an external checkout/payment.

```bash
curl -X POST http://localhost:3000/api/billing/checkout \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer YOUR_TENANT_API_KEY" \
  -d '{
    "tenantId": 2
  }'
```

You should receive a `201 Created` response containing:

```JSON
{
  "checkoutUrl": "GENERATED_CHECKOUT_URL",
  "sessionId": "GENERATED_SESSION_UUID"
}
```

Open `checkoutUrl` in your browser and log in to your Stripe account. Complete the Sandbox checkout using a test card, for example:

```text
VISA TEST CARD NUMBER: 4242 4242 4242 4242
MM/YY: 06/27
SECURITY CODE: 123
NAME ON CARD: Test User
```

After a successful checkout, Stripe redirects you to `http://localhost:3000/api/billing/success` with a response like:

```JSON
{
  "message": "Payment successful! Your PRO plan is being activated via webhook.",
  "sessionId": "GENERATED_SESSION_UUID"
}
```

Go back to your terminal and confirm if your tenant is upgraded to PRO plan:

```bash
curl -X GET http://localhost:3000/api/tenants/2 \
  -H "Authorization: Bearer YOUR_TENANT_API_KEY"
```

#### Sample Response (200 OK):

```JSON
{
    "id": 2,
    "name": "Acme Corp",
    "email": "billing@acme.test",
    "createdAt": "2026-11-26T15:58:57.553Z",
    "subscription": {
        "id": 2,
        "planCode": "PRO",
        "planName": "Pro Tier",
        "status": "ACTIVE",
        "maxTokensPerMonth": 1000000,
        "maxApiCallsPerMonth": 10000,
        "currentPeriodStart": "2026-11-26T16:39:36.220Z",
        "currentPeriodEnd": "2026-12-26T16:39:36.220Z"
    }
}
```

---

## Evaluation & Test Suite Results

The automated Vitest + Supertest integration suite includes these measurable scenarios:

| Evaluation Scenario                       | Expected Behavior                                                                                                    | Observed result                                                                                                   |
| :---------------------------------------- | :------------------------------------------------------------------------------------------------------------------- | :---------------------------------------------------------------------------------------------------------------- |
| Concurrent requests near FREE token limit | One request succeeds; the other is denied; usage remains within quota                                                | Verified: `201` and `402`, 1,350 total tokens                                                                     |
| Exact token quota boundary                | Request reaching 1,500 tokens succeeds; the next request is rejected                                                 | Verified: `201` at 1,500, then `429`                                                                              |
| Same-tenant idempotent retry              | Existing event is returned without a duplicate row                                                                   | Verified by response ID and row count                                                                             |
| Same key, changed prompt                  | Request is rejected with `409`                                                                                       | Verified; only one row stored                                                                                     |
| Same key across different tenants         | Each tenant gets its own usage event                                                                                 | Verified by event IDs and tenant IDs                                                                              |
| API key issuance and authorization        | Raw key is returned at creation; only its hash is stored; missing/invalid key is `401`; cross-tenant access is `403` | Verified by integration tests                                                                                     |
| Pricing and usage rollup                  | Pinned micro-dollar values and total usage agree                                                                     | Verified for standard, cached, and reasoning breakdowns                                                           |
| Invalid/valid/replayed Stripe webhook     | Invalid signature is rejected; signed completion activates PRO; replay does not duplicate processing                 | Verified in integration tests; no live checkout or renewal test; cancellation transition is not separately tested |

---

## Honest Limitations & Non-Goals

- **No Invoicing or Overage Billing:** Requests exceeding the plan quota are strictly blocked (`402 Payment Required` / `429 Too Many Requests`) rather than billed as pay-as-you-go overages.
- **Incomplete Subscription Lifecycle:** Checkout completion and cancellation are handled, but renewal, `PAST_DUE`, proration, invoices, and broader Stripe subscription synchronization are not.
- **Prototype API Key Management:** Keys cannot currently be rotated or revoked, and there is no user/role model or registration throttling.
- **Deterministic LLM Simulator:** Token counts are deterministically generated based on prompt keywords and SHA-256 cache hits rather than calling an external paid LLM API.
- **Exact-Prompt Cache Only:** SHA-256 identifies equal normalized prompt strings, not semantic similarity, and no real LLM response is cached.

---

## AI Transparency Note

AI collaboration during development included Claude, Gemini, and Copilot for tasks described in [BUILDLOG.md](./BUILDLOG.md). All AI-generated code, tests, and documentation were manually reviewed, tested, and verified by the author.
