import { BillingService } from "../services/billing.service.js";
import { Request, Response } from "express";
import {
  idParamSchema,
  createCustomerSchema,
  idempotencyKeySchema,
  promptSchema,
} from "../schemas/billing.schema.js";
import { ForbiddenError } from "../errors/app-error.js";

const service = new BillingService();

export class BillingController {
  async getAllPlans(req: Request, res: Response): Promise<void> {
    const plans = await service.findAllPlans();
    res.status(200).json(plans);
  }
  async getAllTenants(req: Request, res: Response): Promise<void> {
    const tenants = await service.findAllTenants();
    res.status(200).json(tenants);
  }
  async getTenantByIdWithSubscription(
    req: Request,
    res: Response,
  ): Promise<void> {
    const { id } = idParamSchema.parse(req.params);
    if (req.authenticatedTenantId !== id) {
      throw new ForbiddenError(
        "Access denied: API key does not belong to the requested tenant.",
      );
    }
    const tenant = await service.findTenantByIdWithSubscription(id);
    res.status(200).json(tenant);
  }
  async createTenantWithSubscription(
    req: Request,
    res: Response,
  ): Promise<void> {
    const { name, email, planCode } = createCustomerSchema.parse(req.body);
    const newTenant = await service.createTenantWithSubscription({
      name,
      email,
      planCode,
    });
    res.status(201).json(newTenant);
  }
  async createUsageEvent(req: Request, res: Response): Promise<void> {
    const { id } = idParamSchema.parse(req.body);
    const { "idempotency-key": idempotentyKey } = idempotencyKeySchema.parse(
      req.headers,
    );
    const { prompt } = promptSchema.parse(req.body);
    if (req.authenticatedTenantId !== id) {
      throw new ForbiddenError(
        "Access denied: API key does not belong to the requested tenant.",
      );
    }
    const usageEvent = await service.createUsageEvent(
      id,
      prompt,
      idempotentyKey,
    );
    res.status(201).json(usageEvent);
  }
  async getUsageSummary(req: Request, res: Response): Promise<void> {
    const { id: tenantId } = idParamSchema.parse(req.params);
    if (req.authenticatedTenantId !== tenantId) {
      throw new ForbiddenError(
        "Access denied: API key does not belong to the requested tenant.",
      );
    }
    const usage = await service.getPeriodUsage(tenantId);
    res.status(200).json(usage);
  }
}
