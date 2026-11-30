import { Router } from "express";
import { requireAuth } from "../../middlewares/auth.middleware";
import { canPurchase } from "../../middlewares/rbac.middleware";
import { validate } from "../../middlewares/validate.middleware";
import { ReviewsController } from "./reviews.controller";
import {
  productReviewsParamSchema,
  storeReviewsParamSchema,
  upsertReviewSchema,
} from "./reviews.validation";

const router = Router();

router.get("/product/:id", validate(productReviewsParamSchema), ReviewsController.listByProduct);
router.get("/store/:id", validate(storeReviewsParamSchema), ReviewsController.listByStore);
router.post("/", requireAuth, canPurchase, validate(upsertReviewSchema), ReviewsController.upsert);

export default router;
