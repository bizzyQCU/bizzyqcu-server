import { Router } from "express";
import { OrdersController } from "./orders.controller";
import { RefundsController } from "../refunds/refunds.controller";
import { createRefundSchema } from "../refunds/refunds.validation";
import { validate } from "../../middlewares/validate.middleware";
import {
  createOrderSchema,
  updateOrderStatusSchema,
  orderIdParamSchema,
  createOrderMessageSchema,
  paymongoOnboardSchema,
  listOrdersQuerySchema,
} from "./orders.validation";
import { requireAuth } from "../../middlewares/auth.middleware";
import {
  canPurchase,
  isSeller,
  isVerified,
  notMuted,
  notRestricted,
} from "../../middlewares/rbac.middleware";

const router = Router();

// All order operations require authenticated access
router.use(requireAuth);

// 1. Order History
router.get("/my-orders", canPurchase, validate(listOrdersQuerySchema), OrdersController.getMyOrders);
router.get("/seller", isSeller, validate(listOrdersQuerySchema), OrdersController.getSellerOrders);

// 2. Pickup & Campus Delivery Options
router.get("/pickup-locations", OrdersController.getPickupLocations);

// 3. Checkout (Requires verified, unrestricted account)
router.post(
  "/",
  canPurchase,
  isVerified,
  notRestricted,
  validate(createOrderSchema),
  OrdersController.createOrder
);

// 4. Single Order Detail
router.get(
  "/:id",
  validate(orderIdParamSchema),
  OrdersController.getOrderById
);

// 5. Order State Machine Transitions & PayMongo Verification
router.post(
  "/:id/verify-payment",
  OrdersController.verifyPayment
);

router.patch(
  "/:id/status",
  validate(updateOrderStatusSchema),
  OrdersController.updateStatus
);

// 6. Buyer-Seller Communication & Notes
router.get(
  "/:id/messages",
  validate(orderIdParamSchema),
  OrdersController.getOrderMessages
);

router.post(
  "/:id/messages",
  notMuted,
  validate(createOrderMessageSchema),
  OrdersController.createOrderMessage
);

// 6b. Buyer Refund Request
router.post(
  "/:id/refunds",
  canPurchase,
  validate(createRefundSchema),
  RefundsController.create
);

// 7. Seller PayMongo Sub-Account Onboarding & Status
router.get(
  "/seller/paymongo-status",
  isSeller,
  OrdersController.getPaymongoStatus
);

router.post(
  "/seller/paymongo-onboard",
  isSeller,
  isVerified,
  validate(paymongoOnboardSchema),
  OrdersController.onboardPaymongo
);

export default router;
