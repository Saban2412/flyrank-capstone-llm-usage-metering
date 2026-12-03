import crypto from "crypto";

export function generateTenantApiKey(): {
  rawApiKey: string;
  apiKeyHash: string;
} {
  const randomPart = crypto.randomBytes(24).toString("hex");
  const rawApiKey = `sk_tenant_${randomPart}`;
  const apiKeyHash = hashApiKey(rawApiKey);

  return { rawApiKey, apiKeyHash };
}

export function hashApiKey(rawApiKey: string): string {
  return crypto.createHash("sha256").update(rawApiKey).digest("hex");
}
