import type { Request, Response, NextFunction } from "express";
import { TenantRepository } from "../repositories/tenants.repository.js";
import { hashApiKey } from "../utils/apiKeyGenerator.js";
import { UnauthorizedError } from "../errors/app-error.js";

declare global {
  namespace Express {
    interface Request {
      authenticatedTenantId?: number;
    }
  }
}

const tenantRepo = new TenantRepository();

export async function authenticateTenant(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const authHeader = req.headers.authorization;
    const xApiKey = req.headers["x-api-key"];

    let rawKey: string | undefined;
    if (authHeader?.startsWith("Bearer ")) {
      rawKey = authHeader.slice(7).trim();
    } else if (typeof xApiKey === "string") {
      rawKey = xApiKey.trim();
    }

    if (!rawKey) {
      throw new UnauthorizedError(
        "Missing API key. Provide 'Authorization: Bearer <api_key>' or 'x-api-key'.",
      );
    }

    const keyHash = hashApiKey(rawKey);
    const tenantId = await tenantRepo.findTenantIdByApiKeyHash(keyHash);

    if (!tenantId) {
      throw new UnauthorizedError("Invalid API key.");
    }

    req.authenticatedTenantId = tenantId;
    next();
  } catch (error) {
    next(error);
  }
}
