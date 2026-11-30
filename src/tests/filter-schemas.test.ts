import assert from "node:assert/strict";
import { parseSearchProductsQuery } from "../modules/marketplace/catalog.validation";
import { listPublicStoresSchema, sellerProductsQuerySchema } from "../modules/marketplace/marketplace.validation";
import { listOrdersQuerySchema } from "../modules/orders/orders.validation";
import { listVerificationsSchema } from "../modules/admin/verification.validation";
import {
  getComplaintsQuerySchema,
  getAuditLogsQuerySchema,
  getTransactionLogsQuerySchema,
} from "../modules/admin/admin.validation";
import { listRefundsSchema } from "../modules/refunds/refunds.validation";
import { parseDateRangeFilter } from "../utils/queryFilters";

function run() {
  // 1. Catalog search query extensions
  const catValid = parseSearchProductsQuery({
    openOnly: "true",
    paymongoVerified: "true",
    sort: "name_asc",
    minPrice: "50",
    maxPrice: "250",
  });
  assert.equal(catValid.openOnly, true);
  assert.equal(catValid.paymongoVerified, true);
  assert.equal(catValid.sort, "name_asc");
  assert.throws(() => parseSearchProductsQuery({ minPrice: "300", maxPrice: "100" }));

  // 2. Public stores query extensions
  const storesValid = listPublicStoresSchema.shape.query.parse({
    openOnly: "true",
    paymongoVerified: "false",
    sort: "products_desc",
  });
  assert.equal(storesValid.openOnly, true);
  assert.equal(storesValid.paymongoVerified, false);
  assert.equal(storesValid.sort, "products_desc");

  // 3. Seller products query extensions
  const sellerProdValid = sellerProductsQuerySchema.shape.query.unwrap().parse({
    search: "hoodie",
    stockStatus: "LOW_STOCK",
    isAvailable: "true",
    minPrice: "100",
    maxPrice: "500",
    sort: "stock_asc",
  });
  assert.equal(sellerProdValid.stockStatus, "LOW_STOCK");
  assert.equal(sellerProdValid.isAvailable, true);
  assert.equal(sellerProdValid.sort, "stock_asc");
  assert.throws(() =>
    sellerProductsQuerySchema.shape.query.unwrap().parse({ minPrice: "600", maxPrice: "100" })
  );

  // 4. Orders list query schema
  const ordersValid = listOrdersQuerySchema.shape.query.parse({
    search: "ORD-123",
    status: "PREPARING,READY_FOR_PICKUP",
    paymentStatus: "PAID",
    paymentMethod: "GCASH_PAYMONGO",
    deliveryMethod: "ROOM_TO_ROOM",
    from: "2026-11-01",
    to: "2026-11-30",
    sort: "total_desc",
  });
  assert.equal(ordersValid.paymentMethod, "GCASH_PAYMONGO");
  assert.equal(ordersValid.sort, "total_desc");
  assert.throws(() =>
    listOrdersQuerySchema.shape.query.parse({ from: "2026-11-30", to: "2026-11-01" })
  );

  // 5. Verification queue extensions
  const verValid = listVerificationsSchema.shape.query.parse({
    type: "seller",
    sellerType: "STUDENT_ENTERPRISE",
    memberType: "STUDENT",
    sort: "newest",
  });
  assert.equal(verValid.sellerType, "STUDENT_ENTERPRISE");
  assert.equal(verValid.sort, "newest");

  // 6. Admin complaints / audit / transactions / refunds
  const compValid = getComplaintsQuerySchema.shape.query.parse({
    from: "2026-11-01",
    to: "2026-11-30",
    sort: "oldest",
  });
  assert.equal(compValid.sort, "oldest");
  assert.throws(() =>
    getComplaintsQuerySchema.shape.query.parse({ from: "2026-11-30", to: "2026-11-01" })
  );

  const auditValid = getAuditLogsQuerySchema.shape.query.parse({
    search: "APPROVED",
    from: "2026-11-01",
    to: "2026-11-30",
    sort: "oldest",
  });
  assert.equal(auditValid.search, "APPROVED");

  const txValid = getTransactionLogsQuerySchema.shape.query.parse({
    minAmount: "10",
    maxAmount: "1000",
    sort: "amount_desc",
  });
  assert.equal(txValid.sort, "amount_desc");
  assert.throws(() =>
    getTransactionLogsQuerySchema.shape.query.parse({ minAmount: "500", maxAmount: "100" })
  );

  const refundValid = listRefundsSchema.shape.query.parse({
    search: "ORD-1",
    from: "2026-11-01",
    to: "2026-11-30",
    sort: "amount_desc",
  });
  assert.equal(refundValid.search, "ORD-1");
  assert.equal(refundValid.sort, "amount_desc");

  // 7. Date range builder uses inclusive day bounds
  const dr = parseDateRangeFilter("2026-11-01", "2026-11-30");
  assert.ok(dr?.gte instanceof Date);
  assert.ok(dr?.lt instanceof Date);
  assert.ok(dr.lt.getTime() > dr.gte.getTime());

  console.log("All Task C2 filter schema checks passed!");
}

run();
