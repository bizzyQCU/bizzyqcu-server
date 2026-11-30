import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  hasPerishableOrderItems,
  isPerishableCategory,
  withPerishableOrder,
  withPerishableProduct,
} from "../utils/perishable";

describe("Automatic Perishable Goods Classification", () => {
  it("classifies Food & Beverages category variants as perishable", () => {
    assert.equal(
      isPerishableCategory({ name: "Food & Beverages", slug: "food-beverages" }),
      true
    );
    assert.equal(isPerishableCategory({ name: "Food and Beverages" }), true);
    assert.equal(isPerishableCategory("Food & Beverages"), true);
    assert.equal(isPerishableCategory("food-beverages"), true);

    assert.equal(
      isPerishableCategory({ name: "Tech & Accessories", slug: "tech-accessories" }),
      false
    );
    assert.equal(
      isPerishableCategory({ name: "Apparel & Uniforms", slug: "apparel-uniforms" }),
      false
    );
    assert.equal(isPerishableCategory(null), false);
  });

  it("attaches isPerishable automatically on products without manual flags", () => {
    const foodProduct = withPerishableProduct({
      id: "prod-1",
      name: "Chicken Sisig Bowl",
      category: { id: "cat-1", name: "Food & Beverages", slug: "food-beverages" },
    });
    assert.equal(foodProduct.isPerishable, true);

    const merchProduct = withPerishableProduct({
      id: "prod-2",
      name: "QCU Hoodie",
      category: { id: "cat-2", name: "Apparel & Uniforms", slug: "apparel-uniforms" },
    });
    assert.equal(merchProduct.isPerishable, false);
  });

  it("detects perishable items in orders and attaches hasPerishableItems", () => {
    const mixedOrder = withPerishableOrder({
      id: "ord-1",
      items: [
        {
          id: "item-1",
          product: {
            id: "prod-2",
            category: { id: "cat-2", name: "Apparel & Uniforms", slug: "apparel-uniforms" },
          },
        },
        {
          id: "item-2",
          product: {
            id: "prod-1",
            category: { id: "cat-1", name: "Food & Beverages", slug: "food-beverages" },
          },
        },
      ],
    });
    assert.equal(mixedOrder.hasPerishableItems, true);
    assert.equal(hasPerishableOrderItems(mixedOrder.items), true);
    assert.equal(mixedOrder.items[0].isPerishable, false);
    assert.equal(mixedOrder.items[1].isPerishable, true);

    const nonPerishableOrder = withPerishableOrder({
      id: "ord-2",
      items: [
        {
          id: "item-3",
          product: {
            id: "prod-2",
            category: { id: "cat-2", name: "Apparel & Uniforms", slug: "apparel-uniforms" },
          },
        },
      ],
    });
    assert.equal(nonPerishableOrder.hasPerishableItems, false);
    assert.equal(hasPerishableOrderItems(nonPerishableOrder.items), false);
  });
});
