// Fiksirane cijene u mikrodolarima (1 USD = 1.000.000 mikrodolara).
export const PRICING_MICRO_DOLLARS = {
  INPUT_TOKEN: 2, // $2.00 po 1M tokena
  CACHED_INPUT_TOKEN: 1, // $1.00 po 1M tokena (50% popusta za keširane tokene!)
  REASONING_TOKEN: 8, // $8.00 po 1M tokena (4x skuplje jer model "razmišlja")
  OUTPUT_TOKEN: 6, // $6.00 po 1M tokena
  API_CALL: 100, // $0.0001 po API pozivu
} as const;

export const MICRO_DOLLARS_PER_USD = 1_000_000;

export interface TokenBreakdown {
  inputTokens: number;
  cachedInputTokens: number;
  reasoningTokens: number;
  outputTokens: number;
  apiCalls: number;
}

// Izračun se radi cijelim brojevima i odbija vrijednosti izvan sigurnog raspona.
export function calculateEventCostMicroDollars(
  usage: TokenBreakdown,
): number {
  const quantities = [
    usage.inputTokens,
    usage.cachedInputTokens,
    usage.reasoningTokens,
    usage.outputTokens,
    usage.apiCalls,
  ];

  if (
    quantities.some(
      (quantity) => !Number.isSafeInteger(quantity) || quantity < 0,
    )
  ) {
    throw new RangeError(
      "Token counts and API calls must be non-negative safe integers.",
    );
  }

  const cost =
    usage.inputTokens * PRICING_MICRO_DOLLARS.INPUT_TOKEN +
    usage.cachedInputTokens * PRICING_MICRO_DOLLARS.CACHED_INPUT_TOKEN +
    usage.reasoningTokens * PRICING_MICRO_DOLLARS.REASONING_TOKEN +
    usage.outputTokens * PRICING_MICRO_DOLLARS.OUTPUT_TOKEN +
    usage.apiCalls * PRICING_MICRO_DOLLARS.API_CALL;

  if (!Number.isSafeInteger(cost)) {
    throw new RangeError("Calculated cost exceeds JavaScript's safe integer range.");
  }

  return cost;
}

export function microDollarsToUsd(microDollars: number): number {
  if (!Number.isSafeInteger(microDollars) || microDollars < 0) {
    throw new RangeError(
      "Micro-dollar amount must be a non-negative safe integer.",
    );
  }

  return Number(
    (microDollars / MICRO_DOLLARS_PER_USD).toFixed(6),
  );
}
