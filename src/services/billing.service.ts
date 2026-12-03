import {
  BadRequestError,
  NotFoundError,
  TooManyRequestsError,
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
import { generateTenantApiKey } from "../utils/apiKeyGenerator.js";
export class BillingService {
  private plansRepo = new PlansRepository();
  private tenantRepo = new TenantRepository();
  private usageRepo = new UsageRepository();

  async findAllPlans(): Promise<Plans[]> {
    return this.plansRepo.findAll();
  }

  async findAllTenants(): Promise<Tenant[]> {
    return this.tenantRepo.findAllTenants();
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
  }): Promise<{ tenant: Tenant; apiKey: string }> {
    const plan = await this.plansRepo.findByCode(data.planCode);
    if (!plan)
      throw new BadRequestError(
        `Plan code: ${data.planCode} is not available!`,
      );
    const emailExists = await this.tenantRepo.findByEmail(data.email);
    if (emailExists) {
      throw new BadRequestError(`Email ${data.email} already exists!`);
    }

    const { rawApiKey, apiKeyHash } = generateTenantApiKey();
    const result = await this.tenantRepo.createWithSubscription({
      ...data,
      apiKeyHash,
    });
    if (!result)
      throw new BadRequestError(
        "Wrong data format provided! Email and Name must be type of string.",
      );
    return {
      tenant: result,
      apiKey: rawApiKey,
    };
  }

  async createUsageEvent(
    tenantId: number,
    prompt: string,
    idempotencyKey: string,
  ): Promise<UsageEvent> {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");

      const subscription = await this.tenantRepo.findSubscriptionForUpdate(
        tenantId,
        client,
      );
      if (!subscription) {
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

      const usage = await this.usageRepo.getPeriodUsageSummary(
        tenantId,
        subscription.currentPeriodStart,
        subscription.currentPeriodEnd,
        client,
      );

      if (
        usage.totalApiCalls >= subscription.maxApiCallsPerMonth ||
        usage.totalTokens >= subscription.maxTokensPerMonth
      ) {
        throw new TooManyRequestsError(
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
          subscription.maxApiCallsPerMonth ||
        usage.totalTokens + eventTokens > subscription.maxTokensPerMonth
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
        totalTokens: eventTokens,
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

  async getPeriodUsage(tenantId: number): Promise<PeriodUsageSummary> {
    const tenant: TenantWithSubscription =
      await this.findTenantByIdWithSubscription(tenantId);
    return this.usageRepo.getPeriodUsageSummary(
      tenantId,
      tenant.subscription.currentPeriodStart,
      tenant.subscription.currentPeriodEnd,
    );
  }
}
