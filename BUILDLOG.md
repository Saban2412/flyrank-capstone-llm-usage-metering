# Build Log & AI Collaboration Notes

This log documents how AI assistance was used during development, where AI suggestions failed or introduced bugs, and the engineering decisions I made to resolve them.

---

## Phase 1–2: Architecture, Schema & Metering Engine

- **Where AI helped:** Scaffolding the 3-layer TypeScript structure (`routes -> controllers -> services -> repositories`), Zod validation schemas, and initial PostgreSQL migration runner.
- **Where AI / initial drafts went wrong:**
  1. **Cumulative vs. Per-Event Token Bug:** In an early draft of `BillingService.createUsageEvent`, cumulative monthly tokens (`usage.totalTokens + eventTokens`) were accidentally passed into `createEvent()`, which would have caused exponential double-counting on subsequent `SUM(total_tokens)` rollups. I caught this during code review and separated `eventTokens` (stored per row) from `projectedTokens` (used only for the Quota Gate check).
  2. **HTTP Status Code Typos:** Custom error classes initially had `426` instead of `429` (`TooManyRequestsError`) and `409` instead of `402` (`PaymentRequiredError`). Corrected to match HTTP semantics and capstone specs.
  3. **SQL Mapping & `pg` BigInt Strings:** PostgreSQL `SUM()` returns `BIGINT` values as strings in `node-postgres` and lowercases unquoted aliases. Fixed by explicitly casting `::int` / `::float8` and quoting camelCase aliases in SQL.

## Phase 3: Prompt Caching & Deterministic Simulator

- **My Design Addition:** Added a `prompt_hash` (`SHA-256`) column to `usage_events` and scopes lookup by `tenant_id`. The hash detects identical text after trimming and lowercasing; it does not calculate semantic similarity or retrieve a previously generated model response. The deterministic simulator uses a match to return a cache-style response and discounted token breakdown.

## Phase 4: Stripe Sandbox, Webhooks & Docker Networking

- **Challenges & Fixes:**
  1. **Stripe Dashboard Onboarding Lock:** Creating a standard Stripe account from Bosnia & Herzegovina blocked product creation behind business verification. Resolved by switching to Stripe's isolated **Sandboxes** environment.
  2. **Windows Defender Blocking `stripe.exe`:** Windows Security blocked local Stripe CLI execution. Resolved cleanly by containerizing `stripe/stripe-cli` inside `docker-compose.yml` with a local `.stripe-config` volume (added to `.gitignore`).
  3. **Docker Port Collision (`5432` vs `5436`):** Ports `5432–5435` were occupied by other local containers on the host machine. Mapped PostgreSQL to `5436:5432` for host access while overriding `DB_PORT=5432` and `DATABASE_URL` inside the `api` container's internal Docker network.
  4. **Billing Period Reset on Upgrade:** Integration testing revealed that upgrading from `FREE` to `PRO` via webhook resets `current_period_start = NOW()`, meaning monthly usage rollups cleanly begin a fresh 30-day cycle from the moment of subscription activation.

## Phase 5: Quota Concurrency, Money Precision & Idempotency (December 2, 2026)

- **My engineering work:** Added a PostgreSQL transaction around quota read/check/event insert. The service locks the tenant's subscription row with `FOR UPDATE`, so concurrent metering requests for the same tenant serialize before reading usage.
- **Evaluation:** Added a concurrent near-limit test and an exact token-boundary test. The tests verify an allowed request and an over-limit rejection, then inspect the persisted usage totals.
- **Financial terminology correction:** Renamed the internal and public cost unit from micro-cents to micro-dollars without changing numeric rates or persisted amounts. A new migration renamed the database column. Cost calculations validate integer inputs and results with `Number.isSafeInteger`; database `BIGINT` is exact, but JavaScript `number` is only safe through `2^53 - 1`.
- **Idempotency:** Changed uniqueness and lookup to `(tenant_id, idempotency_key)`. A retry with the same prompt returns its original event; reusing the key for a different prompt returns `409 Conflict`. Different tenants can reuse the same key.
- **AI assistance:** Copilot helped review the race condition, discuss transaction and layer-boundary options, and formulate focused test cases. I selected the service-level transaction approach for the current prototype and reviewed the resulting implementation and test outcomes.

## Phase 6: Tenant API Key Authentication (December 3, 2026)

- **My engineering work:** Added random tenant API keys, persisted only their SHA-256 hashes, and added middleware that resolves the authenticated tenant. Protected profile, usage, generation, and checkout operations check that the requested tenant matches that identity. The public tenant-list endpoint was removed.
- **Evaluation:** Integration tests cover one-time key return and hash storage, missing/invalid-key responses (`401`), cross-tenant access denial (`403`), and normal authorized access.
- **Known limitations:** This is tenant-level API key authentication, not an individual-user identity/role system. Key revocation/rotation, registration rate limiting, and PostgreSQL row-level security are not implemented.
- **AI assistance:** Copilot reviewed the API-key flow, found the tenant insert/query issue, suggested request authorization cases, and helped update integration tests. I reviewed the security scope and verified the test suite.

## Phase 7: Verification & Academic Documentation

- **My contribution:** Organized evidence around observable test outcomes rather than broad claims. Updated README and evidence notes to distinguish implemented behavior from prototype limitations, including exact-prompt hashing, supported Stripe events, and the absence of renewal/`PAST_DUE` processing.
- **Test result on December 3, 2026:** `npm run build` completed successfully; `npm test` reported `1` test file passed and `15` tests passed. These are local integration results against the configured PostgreSQL database, not a production or live Stripe renewal evaluation.
- **AI assistance:** Copilot helped compare the dated changes with the mentor's criteria and edit the project documentation. All AI-generated code, tests, and documentation were manually reviewed, tested, and verified by the author.
