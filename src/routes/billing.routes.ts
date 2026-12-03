import { BillingController } from "../controllers/billing.controller.js";
import { Router } from "express";
import { authenticateTenant } from "../middlewares/auth.middleware.js";
const router = Router();
const controller = new BillingController();

//javne rute
router.get("/plans", (req, res) => controller.getAllPlans(req, res));
router.post("/tenants", (req, res) =>
  controller.createTenantWithSubscription(req, res),
);
router.get("/tenants", (req, res) => controller.getAllTenants(req, res));

//zaštićene rute
router.get("/tenants/:id", authenticateTenant, (req, res) =>
  controller.getTenantByIdWithSubscription(req, res),
);
router.post("/generate", authenticateTenant, (req, res) =>
  controller.createUsageEvent(req, res),
);
router.get("/tenants/:id/usage", authenticateTenant, (req, res) =>
  controller.getUsageSummary(req, res),
);
export default router;
