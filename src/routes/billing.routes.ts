import { BillingController } from "../controllers/billing.controller.js";
import { Router } from "express";
const router = Router();
const controller = new BillingController();

router.get("/plans", (req, res) => controller.getAllPlans(req, res));
router.get("/tenants", (req, res) => controller.getAllTenants(req, res));
router.get("/tenants/:id", (req, res) =>
  controller.getTenantByIdWithSubscription(req, res),
);
router.post("/tenants", (req, res) =>
  controller.createTenantWithSubscription(req, res),
);
router.post("/generate", (req, res) => controller.createUsageEvent(req, res));
router.get("/tenants/:id/usage", (req, res) =>
  controller.getUsageSummary(req, res),
);
export default router;
