export type PlanCode = "FREE" | "PRO";
export type SubscriptionStatus = "ACTIVE" | "PAST_DUE" | "CANCELED";

export interface Plans {
  id: number;
  code: PlanCode;
  name: string;
  monthlyPriceCents: number;
  maxTokensPerMonth: number;
  maxApiCallsPerMonth: number;
}
export interface TenantWithSubscription {
  id: number;
  name: string;
  email: string;
  createdAt: Date;
  subscription: {
    id: number;
    planCode: PlanCode;
    planName: string;
    status: SubscriptionStatus;
    maxTokensPerMonth: number;
    maxApiCallsPerMonth: number;
    currentPeriodStart: Date;
    currentPeriodEnd: Date;
  };
}
export interface Tenant {
  id: number;
  name: string;
  email: string;
  createdAt: Date;
}
export interface UsageEvent {
  id: number;
  tenantId: number;
  idempotencyKey: string;
  endpoint: string;
  apiCalls: number;
  inputTokens: number;
  cachedInputTokens: number;
  reasoningTokens: number;
  outputTokens: number;
  totalTokens: number;
  costMicroDollars: number;
  responsePayload: Record<string, unknown>;
  recordedAt: Date;
  promptHash: string;
}
export interface PeriodUsageSummary {
  totalApiCalls: number;
  totalInputTokens: number;
  totalCachedInputTokens: number;
  totalReasoningTokens: number;
  totalOutputTokens: number;
  totalTokens: number;
  totalCostMicroDollars: number;
}
export interface CreateUsageEventInput {
  tenantId: number;
  idempotencyKey: string;
  endpoint: string;
  apiCalls: number;
  inputTokens: number;
  cachedInputTokens: number;
  reasoningTokens: number;
  outputTokens: number;
  totalTokens: number;
  costMicroDollars: number;
  responsePayload: Record<string, unknown>;
  promptHash: string;
}
export interface LockedSubscriptionQuota {
  currentPeriodStart: Date;
  currentPeriodEnd: Date;
  maxTokensPerMonth: number;
  maxApiCallsPerMonth: number;
}

export interface LockedSubscriptionRow {
  current_period_start: Date;
  current_period_end: Date;
  max_tokens_per_month: string | number;
  max_api_calls_per_month: string | number;
}
