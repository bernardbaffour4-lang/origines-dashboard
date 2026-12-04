import { desc, eq } from "drizzle-orm";
import { db, schema } from "@/db";
import { getSetting } from "@/lib/settings";
import { EBAY_MAX_SKU, WIX_MAX_SKU, baseSku, unitLabel, unitSku } from "@/lib/sku";
import { wixConfigured } from "@/lib/wix/client";
import { matchReason } from "./match";
import { INVENTORY_SETTINGS } from "./sync";

const { channelListings: L, channelAccounts: A, wixProducts: W, units: U, inventoryLog: IL } = schema;

export type UnitRow = {
  id: string;
  unitNo: number;
  label: string;
  wantSku: string; // shown when a number is still to be written
  baseSku: string | null;
  title: string;
  status: "AVAILABLE" | "SOLD";
  soldAt: Date | null;
  soldRef: string | null;
  closeDone: boolean;
  pairedBy: string | null;
  ebay: {
    id: string;
    itemId: string;
    sku: string | null;
    price: string | null;
    live: boolean;
    closable: boolean;
    viewUrl: string | null;
  } | null;
  wix: { id: string; productId: string; name: string | null; sku: string | null; available: boolean } | null;
  skuPending: boolean; // unit number not yet written to a channel
  attention: string | null; // something you need to look at
};

export type PairSuggestion = {
  ebayUnit: { id: string; label: string; sku: string | null; title: string };
  candidates: { id: string; label: string; sku: string | null; title: string; reason: string }[];
};

export type UnitFilter = "all" | "available" | "sold" | "paired" | "ebay_only" | "wix_only" | "attention";

export async function getUnitsView(filter: UnitFilter, q?: string) {
  const units = await db.select().from(U).orderBy(U.unitNo);
  const listings = await db
    .select({ l: L })
    .from(L)
    .innerJoin(A, eq(L.channelAccountId, A.id))
    .where(eq(A.channel, "EBAY"));
  const lById = new Map(listings.map(({ l }) => [l.id, l]));
  const wix = await db.select().from(W);
  const wById = new Map(wix.map((w) => [w.inventoryItemId, w]));
  const failures = await db
    .select({ unitId: IL.unitId, note: IL.note, at: IL.createdAt })
    .from(IL)
    .where(eq(IL.ok, false))
    .orderBy(desc(IL.createdAt))
    .limit(200);
  const lastFailure = new Map<string, string>();
  for (const f of failures) if (f.unitId && !lastFailure.has(f.unitId) && f.at.getTime() > Date.now() - 864e5) lastFailure.set(f.unitId, f.note ?? "");

  const rows: UnitRow[] = units.map((u) => {
    const l = u.ebayListingId ? lById.get(u.ebayListingId) : undefined;
    const w = u.wixItemId ? wById.get(u.wixItemId) : undefined;
    // Each channel keeps its own part number; only the unit number is added
    const wantFor = (current: string | null | undefined, max: number) => unitSku(baseSku(current) ?? u.baseSku, u.unitNo, max);
    const want = unitSku(u.baseSku, u.unitNo);
    const ebay = l
      ? {
          id: l.id,
          itemId: l.externalId,
          sku: l.externalSku,
          price: l.price,
          live: l.status === "ACTIVE",
          closable: l.listingType === "FixedPriceItem" && !l.hasVariations,
          viewUrl: l.viewUrl,
        }
      : null;
    const wx = w
      ? {
          id: w.inventoryItemId,
          productId: w.productId,
          name: w.name,
          sku: w.sku,
          available: w.status === "ACTIVE" && (w.trackQuantity ? (w.quantity ?? 0) > 0 : w.inStock === true),
        }
      : null;
    const skuPending =
      u.status === "AVAILABLE" &&
      ((!!ebay?.live && ebay.closable && (ebay.sku ?? "").trim() !== wantFor(ebay.sku, EBAY_MAX_SKU)) ||
        (!!wx && w?.status === "ACTIVE" && (wx.sku ?? "").trim() !== wantFor(wx.sku, Infinity) && wantFor(wx.sku, Infinity).length <= WIX_MAX_SKU));
    let attention: string | null = null;
    if (u.status === "SOLD" && ebay?.live && !ebay.closable) attention = "Sold — end this auction / variation listing yourself on eBay";
    else if (u.status === "SOLD" && !u.closeDone) attention = lastFailure.get(u.id) ?? "Sold — closing the other listing on the next sync";
    else if (lastFailure.has(u.id)) attention = lastFailure.get(u.id)!;
    return {
      id: u.id,
      unitNo: u.unitNo,
      label: unitLabel(u.unitNo),
      wantSku: want,
      baseSku: u.baseSku,
      title: l?.title ?? w?.name ?? u.title ?? "",
      status: u.status as "AVAILABLE" | "SOLD",
      soldAt: u.soldAt,
      soldRef: u.soldRef,
      closeDone: u.closeDone,
      pairedBy: u.pairedBy,
      ebay,
      wix: wx,
      skuPending,
      attention,
    };
  });

  // Only units with something live, or sold in the last 30 days
  const recent = Date.now() - 30 * 864e5;
  const visible = rows.filter(
    (r) => (r.status === "AVAILABLE" && (r.ebay?.live || r.wix)) || (r.status === "SOLD" && (r.soldAt?.getTime() ?? 0) > recent),
  );

  // Pairing suggestions: eBay-only ↔ website-only available units with matching part numbers
  const ebayOnly = visible.filter((r) => r.status === "AVAILABLE" && r.ebay?.live && !r.wix && r.pairedBy !== "SPLIT");
  const wixOnly = visible.filter((r) => r.status === "AVAILABLE" && r.wix && !r.ebay && r.pairedBy !== "SPLIT");
  const suggestions: PairSuggestion[] = [];
  for (const e of ebayOnly) {
    const candidates = wixOnly
      .map((w) => ({ w, reason: matchReason(e.baseSku, w.baseSku) }))
      .filter((x) => x.reason)
      .map(({ w, reason }) => ({ id: w.id, label: w.label, sku: w.wix?.sku ?? null, title: w.title, reason: reason! }));
    if (candidates.length) {
      suggestions.push({ ebayUnit: { id: e.id, label: e.label, sku: e.ebay?.sku ?? null, title: e.title }, candidates });
    }
  }

  const stats = {
    units: visible.filter((r) => r.status === "AVAILABLE").length,
    paired: visible.filter((r) => r.status === "AVAILABLE" && r.ebay && r.wix).length,
    ebayOnly: visible.filter((r) => r.status === "AVAILABLE" && r.ebay && !r.wix).length,
    wixOnly: visible.filter((r) => r.status === "AVAILABLE" && r.wix && !r.ebay).length,
    sold: visible.filter((r) => r.status === "SOLD").length,
    attention: visible.filter((r) => r.attention).length,
    skuPending: visible.filter((r) => r.skuPending).length,
  };

  let shown = visible;
  if (filter === "available") shown = shown.filter((r) => r.status === "AVAILABLE");
  if (filter === "sold") shown = shown.filter((r) => r.status === "SOLD");
  if (filter === "paired") shown = shown.filter((r) => r.ebay && r.wix);
  if (filter === "ebay_only") shown = shown.filter((r) => r.ebay && !r.wix);
  if (filter === "wix_only") shown = shown.filter((r) => r.wix && !r.ebay);
  if (filter === "attention") shown = shown.filter((r) => r.attention);
  if (q) {
    const n = q.toLowerCase();
    shown = shown.filter(
      (r) =>
        r.label.toLowerCase().includes(n) ||
        (r.baseSku ?? "").toLowerCase().includes(n) ||
        r.title.toLowerCase().includes(n) ||
        (r.ebay?.itemId ?? "").includes(n) ||
        (r.wix?.name ?? "").toLowerCase().includes(n),
    );
  }
  // Needs attention first, then by part number so twins sit together
  shown = [...shown].sort(
    (a, b) =>
      Number(!!b.attention) - Number(!!a.attention) ||
      (a.baseSku ?? "~").localeCompare(b.baseSku ?? "~") ||
      a.unitNo - b.unitNo,
  );

  const log = await db.select().from(IL).orderBy(desc(IL.createdAt)).limit(50);
  return {
    rows: shown,
    stats,
    suggestions,
    log,
    enabled: await getSetting<boolean>(INVENTORY_SETTINGS.enabled, true),
    wixConnected: wixConfigured(),
  };
}
