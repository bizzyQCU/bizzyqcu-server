export const PERISHABLE_CATEGORY_SLUGS = new Set([
  "food-beverages",
  "food-and-beverages",
]);

export const PERISHABLE_NON_CANCELLABLE_MESSAGE =
  "Orders containing perishable goods (Food & Beverages) cannot be cancelled once the order has been placed.";

type CategoryLike =
  | string
  | { name?: string | null; slug?: string | null }
  | null
  | undefined;

export function isPerishableCategory(category: CategoryLike): boolean {
  if (!category) return false;
  if (typeof category === "string") {
    const trimmed = category.trim().toLowerCase();
    if (PERISHABLE_CATEGORY_SLUGS.has(trimmed)) return true;
    const normalized = trimmed
      .replace(/&/g, "and")
      .replace(/[-_\s]+/g, " ");
    return normalized === "food and beverages" || normalized === "food beverages";
  }

  const slug = category.slug?.trim().toLowerCase();
  if (slug && PERISHABLE_CATEGORY_SLUGS.has(slug)) {
    return true;
  }

  const name = category.name
    ?.trim()
    .toLowerCase()
    .replace(/&/g, "and")
    .replace(/\s+/g, " ");
  return name === "food and beverages" || name === "food beverages";
}

export function withPerishableProduct<T extends { category?: CategoryLike }>(
  product: T
): T & { isPerishable: boolean } {
  return {
    ...product,
    isPerishable: isPerishableCategory(product.category),
  };
}

type OrderItemLike = {
  product?: { category?: CategoryLike } | null;
};

export function hasPerishableOrderItems(
  items?: OrderItemLike[] | null
): boolean {
  if (!Array.isArray(items)) return false;
  return items.some((item) => isPerishableCategory(item.product?.category));
}

export function withPerishableOrder<
  T extends { items?: OrderItemLike[] | null }
>(
  order: T
): Omit<T, "items"> & {
  hasPerishableItems: boolean;
  items: T["items"] extends Array<infer I>
    ? Array<I & { isPerishable: boolean }>
    : T["items"];
} {
  const hasPerishableItems = hasPerishableOrderItems(order.items);
  return {
    ...order,
    hasPerishableItems,
    ...(Array.isArray(order.items)
      ? {
          items: order.items.map((item) => ({
            ...item,
            isPerishable: isPerishableCategory(item.product?.category),
          })),
        }
      : {}),
  } as unknown as Omit<T, "items"> & {
    hasPerishableItems: boolean;
    items: T["items"] extends Array<infer I>
      ? Array<I & { isPerishable: boolean }>
      : T["items"];
  };
}
