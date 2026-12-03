import { Router } from "express";
import { StripeController } from "../controllers/stripe.controller.js";
import { authenticateTenant } from "../middlewares/auth.middleware.js";

export function createBillingRouter(
  stripeController: StripeController,
): Router {
  const router = Router();

  router.post("/checkout", authenticateTenant, stripeController.createCheckout);
  router.get("/success", stripeController.checkoutSuccess);
  router.get("/cancel", stripeController.checkoutCancel);

  return router;
}
