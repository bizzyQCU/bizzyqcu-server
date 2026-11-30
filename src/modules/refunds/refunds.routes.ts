import { Router } from "express";
import { requireAuth } from "../../middlewares/auth.middleware";
import { canPurchase, isSeller } from "../../middlewares/rbac.middleware";
import { validate } from "../../middlewares/validate.middleware";
import { RefundsController } from "./refunds.controller";
import { listRefundsSchema, sellerDecisionSchema } from "./refunds.validation";

const router = Router();
router.use(requireAuth);

router.get("/my", canPurchase, validate(listRefundsSchema), RefundsController.listMine);
router.get("/seller", isSeller, validate(listRefundsSchema), RefundsController.listSeller);
router.patch(
  "/:id/seller-decision",
  isSeller,
  validate(sellerDecisionSchema),
  RefundsController.sellerDecision
);

export default router;
