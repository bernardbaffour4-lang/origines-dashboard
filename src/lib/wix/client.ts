/**
 * Wix REST client (API key auth). Endpoints and request shapes follow Wix's
 * "Update Product Stock and Pre-Order (Catalog V3)" recipe:
 * https://dev.wix.com/docs/api-reference/business-solutions/stores/skills/update-product-stock-and-pre-order-catalog-v3
 */

export function wixConfigured() {
  return Boolean(process.env.WIX_API_KEY && process.env.WIX_SITE_ID);
}

async function wixRequest<T>(method: "GET" | "POST" | "PATCH", path: string, body?: unknown): Promise<T> {
  const apiKey = process.env.WIX_API_KEY;
  const siteId = process.env.WIX_SITE_ID;
  if (!apiKey || !siteId) throw new Error("Missing WIX_API_KEY or WIX_SITE_ID in environment");
  const base = process.env.WIX_API_BASE ?? "https://www.wixapis.com"; // overridable for tests only
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { Authorization: apiKey, "wix-site-id": siteId, "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
    cache: "no-store",
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`Wix ${path} failed (${res.status}): ${text.slice(0, 400)}`);
  return JSON.parse(text) as T;
}

export const wixPost = <T>(path: string, body: unknown) => wixRequest<T>("POST", path, body);

// ---------- Inventory items (Catalog V3) ----------

export type WixInventoryItem = {
  id: string;
  revision?: string;
  productId: string;
  variantId?: string;
  trackQuantity?: boolean;
  quantity?: number;
  inStock?: boolean;
  availabilityStatus?: string;
  product?: { name?: string; variantName?: string; variantSku?: string };
};

type QueryResponse = {
  inventoryItems?: WixInventoryItem[];
  pagingMetadata?: { hasNext?: boolean; cursors?: { next?: string } };
};

export async function queryInventoryItems(filter?: Record<string, unknown>): Promise<WixInventoryItem[]> {
  const all: WixInventoryItem[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < 50; page++) {
    const query: Record<string, unknown> = cursor
      ? { cursorPaging: { limit: 1000, cursor } }
      : { cursorPaging: { limit: 1000 }, ...(filter ? { filter } : {}) };
    const res = await wixPost<QueryResponse>("/stores/v3/inventory-items/query", { query });
    all.push(...(res.inventoryItems ?? []));
    cursor = res.pagingMetadata?.hasNext ? res.pagingMetadata.cursors?.next : undefined;
    if (!cursor) break;
  }
  return all;
}

type BulkUpdateResponse = {
  results?: {
    item?: WixInventoryItem;
    itemMetadata?: { id?: string; success?: boolean; error?: { code?: string; description?: string } };
  }[];
};

/**
 * Mark inventory items out of stock.
 * Tracked items: quantity 0 (tracking stays on). Untracked items: inStock false.
 * Reads each item first for a fresh `revision`, as Bulk Update requires.
 * Returns per-item success.
 */
export async function markOutOfStock(
  items: { inventoryItemId: string; productId: string }[],
): Promise<{ inventoryItemId: string; ok: boolean; error?: string }[]> {
  if (!items.length) return [];
  const productIds = [...new Set(items.map((i) => i.productId))];
  const fresh = await queryInventoryItems({ productId: { $in: productIds } });
  const byId = new Map(fresh.map((f) => [f.id, f]));

  const out: { inventoryItemId: string; ok: boolean; error?: string }[] = [];
  const updates: { inventoryItem: Record<string, unknown> }[] = [];
  for (const i of items) {
    const f = byId.get(i.inventoryItemId);
    if (!f) {
      out.push({ inventoryItemId: i.inventoryItemId, ok: false, error: "Product not found on Wix (deleted?)" });
      continue;
    }
    updates.push({
      inventoryItem: f.trackQuantity
        ? { id: f.id, revision: f.revision, quantity: 0 }
        : { id: f.id, revision: f.revision, inStock: false },
    });
  }
  if (updates.length) {
    const res = await wixPost<BulkUpdateResponse>("/stores/v3/bulk/inventory-items/update", {
      inventoryItems: updates,
      reason: "MANUAL",
      returnEntity: true,
    });
    const results = res.results ?? [];
    updates.forEach((u, idx) => {
      const r = results[idx];
      const id = String(u.inventoryItem.id);
      if (r?.itemMetadata?.success) out.push({ inventoryItemId: id, ok: true });
      else
        out.push({
          inventoryItemId: id,
          ok: false,
          error: r?.itemMetadata?.error
            ? `${r.itemMetadata.error.code ?? ""} ${r.itemMetadata.error.description ?? ""}`.trim()
            : "No result returned by Wix",
        });
    });
  }
  return out;
}

// ---------- Product SKU (Catalog V3) ----------
// Follows "Prepare a Price or SKU Update" in Wix's Update Product recipe:
// https://dev.wix.com/docs/api-reference/business-solutions/stores/skills/update-product-with-options-catalog-v3
// Read the product, rebuild the complete options + variants (each variant keeps its
// id, choices, price and other writable fields), change only the SKU, PATCH once.

type Amount = { amount?: string };
type WixVariant = {
  id: string;
  visible?: boolean;
  sku?: string;
  barcode?: string;
  physicalProperties?: Record<string, unknown> & { pricePerUnit?: Record<string, unknown> };
  choices?: { optionChoiceNames?: { optionName?: string; choiceName?: string; renderType?: string } }[];
  price: { actualPrice: Amount; compareAtPrice?: Amount };
  revenueDetails?: { cost?: Amount };
  digitalProperties?: { digitalFile?: { id?: string } };
};
type WixProduct = {
  id: string;
  revision: string;
  options?: {
    id?: string;
    name?: string;
    optionRenderType?: string;
    choicesSettings: { choices: Record<string, unknown>[] };
  }[];
  variantsInfo: { variants: WixVariant[] };
};

const pick = (source: Record<string, unknown>, keys: string[]) =>
  Object.fromEntries(keys.filter((k) => source[k] !== undefined).map((k) => [k, structuredClone(source[k])]));

export async function updateVariantSku(productId: string, variantId: string | null, sku: string) {
  const fields = [
    "VARIANT_OPTION_CHOICE_NAMES",
    "MERCHANT_DATA",
    "PRODUCT_CHOICES_MEDIA_REFERENCES",
    "PRODUCT_CHOICES_DISPLAY_IMAGE",
  ]
    .map((f) => `fields=${f}`)
    .join("&");
  const { product } = await wixRequest<{ product: WixProduct }>("GET", `/stores/v3/products/${productId}?${fields}`);

  const options = (product.options ?? []).map((option) => ({
    ...pick(option as Record<string, unknown>, ["id", "name", "optionRenderType"]),
    choicesSettings: {
      choices: option.choicesSettings.choices.map((c) =>
        pick(c, ["choiceId", "name", "choiceType", "colorCode", "media", "displayImage"]),
      ),
    },
  }));
  const amountOnly = (v: Amount) => ({ amount: v.amount });
  const variants = product.variantsInfo.variants.map((v) => {
    const copy: Record<string, unknown> = pick(v as unknown as Record<string, unknown>, [
      "id",
      "visible",
      "sku",
      "barcode",
      "physicalProperties",
    ]);
    copy.choices = (v.choices ?? []).map((c) => ({
      optionChoiceNames: pick((c.optionChoiceNames ?? {}) as Record<string, unknown>, ["optionName", "choiceName", "renderType"]),
    }));
    const price: Record<string, unknown> = { actualPrice: amountOnly(v.price.actualPrice) };
    if (v.price.compareAtPrice) price.compareAtPrice = amountOnly(v.price.compareAtPrice);
    copy.price = price;
    if (v.revenueDetails?.cost) copy.revenueDetails = { cost: amountOnly(v.revenueDetails.cost) };
    if (v.digitalProperties) {
      copy.digitalProperties = v.digitalProperties.digitalFile ? { digitalFile: { id: v.digitalProperties.digitalFile.id } } : {};
    }
    const pp = copy.physicalProperties as { pricePerUnit?: Record<string, unknown> } | undefined;
    if (pp?.pricePerUnit) delete pp.pricePerUnit.value;
    return copy;
  });

  const target = variantId ? variants.find((v) => v.id === variantId) : variants.length === 1 ? variants[0] : undefined;
  if (!target) throw new Error("Couldn't find the product variant to update on Wix");
  if (target.sku === sku) return; // already correct
  target.sku = sku;

  const res = await wixRequest<{ product: WixProduct }>("PATCH", `/stores/v3/products/${productId}`, {
    product: { id: product.id, revision: product.revision, options, variantsInfo: { variants } },
  });
  const saved = res.product.variantsInfo.variants.find((v) => v.id === target.id);
  if (saved?.sku !== sku) throw new Error("Wix accepted the update but the SKU didn't change");
}
