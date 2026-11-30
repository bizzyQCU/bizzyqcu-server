import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  ORDER_TRANSITIONS,
  ROLE_ALLOWED_STATUSES,
  assertRoleCanSetStatus,
  assertValidTransition,
  isTerminal,
} from "../modules/orders/order.state";
import {
  computeRefundableBalance,
  resolvePaymentStatusAfterRefund,
} from "../modules/refunds/refunds.service";

describe("Transaction State Machine & Refund Invariants", () => {
  it("supports REJECTED, EXPIRED, FAILED transitions and enforces terminal immutability", () => {
    assert.ok(ORDER_TRANSITIONS.PENDING_PAYMENT.includes("EXPIRED"));
    assert.ok(ORDER_TRANSITIONS.PENDING_PAYMENT.includes("FAILED"));
    assert.ok(ORDER_TRANSITIONS.PENDING_CONFIRMATION.includes("REJECTED"));

    for (const terminal of ["COMPLETED", "CANCELLED", "REJECTED", "EXPIRED", "FAILED"] as const) {
      assert.strictEqual(isTerminal(terminal), true);
      assert.deepStrictEqual(ORDER_TRANSITIONS[terminal], []);
      assert.throws(() => assertValidTransition(terminal, "CANCELLED"), /Invalid order transition/);
    }
  });

  it("enforces delivery method rules out of PREPARING", () => {
    assert.doesNotThrow(() => assertValidTransition("PREPARING", "READY_FOR_PICKUP", "PICKUP"));
    assert.throws(
      () => assertValidTransition("PREPARING", "OUT_FOR_DELIVERY", "PICKUP"),
      /PICKUP delivery method/
    );
    assert.doesNotThrow(() =>
      assertValidTransition("PREPARING", "OUT_FOR_DELIVERY", "ROOM_TO_ROOM")
    );
    assert.throws(
      () => assertValidTransition("PREPARING", "READY_FOR_PICKUP", "ROOM_TO_ROOM"),
      /ROOM_TO_ROOM delivery method/
    );
  });

  it("restricts role status permissions appropriately", () => {
    assert.deepStrictEqual(ROLE_ALLOWED_STATUSES.BUYER, ["CANCELLED"]);
    assert.throws(() => assertRoleCanSetStatus("BUYER", "PREPARING"), /not allowed/);
    assert.doesNotThrow(() => assertRoleCanSetStatus("SELLER", "REJECTED"));
    assert.throws(() => assertRoleCanSetStatus("SELLER", "EXPIRED"), /not allowed/);
    assert.doesNotThrow(() => assertRoleCanSetStatus("ADMIN", "EXPIRED"));
  });

  it("computes remaining refundable balance and post-refund payment status accurately", () => {
    assert.strictEqual(computeRefundableBalance(250, 0), 250);
    assert.strictEqual(computeRefundableBalance(250, 100), 150);
    assert.strictEqual(computeRefundableBalance(250, 260), 0);

    assert.strictEqual(resolvePaymentStatusAfterRefund(250, 100), "PARTIALLY_REFUNDED");
    assert.strictEqual(resolvePaymentStatusAfterRefund(250, 250), "REFUNDED");
  });
});
