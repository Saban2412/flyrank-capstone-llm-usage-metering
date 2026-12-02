import {
  BadRequestError,
  NotFoundError,
  ToManyRequestError,
  PaymentRequiredError,
  ConflictError,
} from "../errors/app-error.js";
import { PlansRepository } from "../repositories/plans.repository.js";
import { TenantRepository } from "../repositories/tenants.repository.js";
import { UsageRepository } from "../repositories/usage.repository.js";
import {
  CreateUsageEventInput,
  PlanCode,
  Plans,
  UsageEvent,
  Tenant,
  PeriodUsageSummary,
  TenantWithSubscription,
} from "../types/billing.js";
import { generatePromptHash } from "../utils/promptHash.js";
import { simulateAiCompletion } from "../utils/llmSimulator.js";
import { calculateEventCostMicroDollars } from "../config/pricing.js";
import { pool } from "../db/pool.js";
export class BillingService {
  private plansRepo = new PlansRepository();
  private tenantRepo = new TenantRepository();
  private usageRepo = new UsageRepository();

  async findAllPlans(): Promise<Plans[]> {
    const result = await this.plansRepo.findAll();
    return result;
  }
  async findAllTenants(): Promise<Tenant[]> {
    const result = await this.tenantRepo.findAllTenants();
    return result;
  }
  async findTenantByIdWithSubscription(
    id: number,
  ): Promise<TenantWithSubscription> {
    const result = await this.tenantRepo.findByIdWithSubscription(id);
    if (!result) throw new NotFoundError(`Tenant with id ${id} is not found!`);
    return result;
  }
  async createTenantWithSubscription(data: {
    name: string;
    email: string;
    planCode: PlanCode;
  }): Promise<Tenant> {
    const plan = await this.plansRepo.findByCode(data.planCode);
    if (!plan)
      throw new BadRequestError(
        `Plan code: ${data.planCode} is not available!`,
      );
    const tenants = await this.findAllTenants();
    tenants.forEach((t) => {
      if (t.email === data.email) {
        throw new BadRequestError(`Email ${data.email} already exists!`);
      }
    });
    const result = await this.tenantRepo.createWithSubscription(data);
    if (!result)
      throw new BadRequestError(
        "Wrong data format provided! Email and Name must be type of string.",
      );
    return result;
  }
  async updateSubscriptionPlan(
    tenantId: number,
    planCode: PlanCode,
  ): Promise<Tenant> {
    return await this.tenantRepo.updateSubscriptionPlan(tenantId, planCode);
  }
  async createUsageEvent(
    tenantId: number,
    prompt: string,
    idempotencyKey: string,
  ): Promise<UsageEvent> {
    return await this.createUsageEventTransaction(
      tenantId,
      prompt,
      idempotencyKey,
    );
  }
  async getPeriodUsage(tenantId: number): Promise<PeriodUsageSummary> {
    const tenant: TenantWithSubscription =
      await this.findTenantByIdWithSubscription(tenantId);
    const usage = await this.usageRepo.getPeriodUsageSummary(
      tenantId,
      tenant.subscription.currentPeriodStart,
      tenant.subscription.currentPeriodEnd,
    );
    return usage;
  }
  private async createUsageEventTransaction(
    tenantId: number,
    prompt: string,
    idempotencyKey: string,
  ): Promise<UsageEvent> {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const subscriptionResult = await client.query(
        `SELECT
          s.current_period_start,
          s.current_period_end,
          p.max_tokens_per_month,
          p.max_api_calls_per_month
          FROM subscriptions s
          JOIN plans p ON p.id = s.plan_id
          WHERE s.tenant_id = $1
          FOR UPDATE OF s;`,
        [tenantId],
      );
      if (subscriptionResult.rows.length === 0) {
        throw new NotFoundError(`Tenant with id ${tenantId} is not found!`);
      }

      const hashPrompt = generatePromptHash(prompt);
      const existingEvent = await this.usageRepo.findByTenantAndIdempotencyKey(
        idempotencyKey,
        tenantId,
        client,
      );
      if (existingEvent) {
        if (existingEvent.promptHash !== hashPrompt) {
          throw new ConflictError(
            "Idempotency key conflict: payload does not match the original request.",
          );
        }
        await client.query("COMMIT");
        return existingEvent;
      }

      const tenant = await this.tenantRepo.findByIdWithSubscription(
        tenantId,
        client,
      );
      if (!tenant) {
        throw new NotFoundError(`Tenant with id ${tenantId} is not found!`);
      }

      const usage = await this.usageRepo.getPeriodUsageSummary(
        tenantId,
        tenant.subscription.currentPeriodStart,
        tenant.subscription.currentPeriodEnd,
        client,
      );

      if (
        usage.totalApiCalls >= tenant.subscription.maxApiCallsPerMonth ||
        usage.totalTokens >= tenant.subscription.maxTokensPerMonth
      ) {
        throw new ToManyRequestError(
          "The tenant has exceeded the monthly plan limit!",
        );
      }
      const isCacheHit = await this.usageRepo.findByPromptHash(
        tenantId,
        hashPrompt,
        client,
      );
      const aiCompletion = simulateAiCompletion(prompt, isCacheHit);

      const eventTokens =
        aiCompletion.inputTokens +
        aiCompletion.cachedInputTokens +
        aiCompletion.reasoningTokens +
        aiCompletion.outputTokens;

      if (
        usage.totalApiCalls + aiCompletion.apiCalls >
          tenant.subscription.maxApiCallsPerMonth ||
        usage.totalTokens + eventTokens > tenant.subscription.maxTokensPerMonth
      ) {
        throw new PaymentRequiredError(
          "Request exceeds remaining monthly quota. Upgrade to PRO!",
        );
      }

      const totalCost = calculateEventCostMicroDollars(aiCompletion);

      const data: CreateUsageEventInput = {
        tenantId,
        idempotencyKey,
        endpoint: "POST /api/generate",
        apiCalls: aiCompletion.apiCalls,
        inputTokens: aiCompletion.inputTokens,
        cachedInputTokens: aiCompletion.cachedInputTokens,
        reasoningTokens: aiCompletion.reasoningTokens,
        outputTokens: aiCompletion.outputTokens,
        totalTokens: eventTokens, // Samo tokeni ovog događaja!
        costMicroDollars: totalCost,
        responsePayload: {
          model: aiCompletion.model,
          answer: aiCompletion.answer,
        },
        promptHash: hashPrompt,
      };

      const result = await this.usageRepo.createUsageEvent(data, client);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }
}
