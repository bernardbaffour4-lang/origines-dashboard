/**
 * Inventory sync — one record per PHYSICAL item ("unit").
 *
 * Every unit has its own number (U0001, U0002 …), written onto its eBay custom
 * label and Wix SKU as "<part number>-U0001". A unit is linked to at most one
 * eBay listing and one Wix product, so twins with identical details stay apart:
 * sales are matched by the exact eBay item number / Wix product that was bought.
 *
 * Every 5 minutes (after orders are fetched):
 *  1. eBay listings and Wix products are refreshed.
 *  2. New listings/products get a unit. When a part number appears exactly once
 *     on eBay and exactly once on Wix, the two are paired as one unit
 *     automatically; everything else (twins, near-miss SKUs) waits for you.
 *  3. Sold units close their partner: eBay listing ENDED, Wix product OUT OF STOCK.
 *  4. Unit numbers are written to eBay and Wix where missing.
 * Nothing is ever re-opened automatically.
 *
 * IMPORTANT: database queries run one after another — never in parallel
 * (Supabase transaction pooler, see src/db/index.ts).
 */
import { and, asc, eq, gte, inArray, isNull, lt, sql } from "drizzle-orm";
import { db, schema } from "@/db";
import { syncEbayListings } from "@/lib/ebay/listings";
import { endFixedPriceItem, reviseItemSku } from "@/lib/ebay/trading";
import { acquireLock, getSetting, releaseLock } from "@/lib/settings";
import { EBAY_MAX_SKU, WIX_MAX_SKU, baseSku, sameBase, unitLabel, unitNoFromSku, unitSku } from "@/lib/sku";
import { logSync } from "@/lib/sync/upsert-order";
import { markOutOfStock, queryInventoryItems, updateVariantSku, wixConfigured } from "@/lib/wix/client";

const { channelListings: L, channelAccounts: A, wixProducts: W, units: U, inventoryLog: IL } = schema;

export const INVENTORY_SETTINGS = {
  enabled: "inventory_sync_enabled",
  lock: "inventory_lock",
} as const;

const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 400);
type Unit = typeof U.$inferSelect;

// ---------------------------------------------------------------------------
// Logging
// ---------------------------------------------------------------------------

export async function logInventory(entry: typeof IL.$inferInsert) {
  // Don't repeat the same failure every 5 minutes: once per 6 hours is enough
  if (entry.ok === false && entry.externalId) {
    const [recent] = await db
      .select({ id: IL.id })
      .from(IL)
      .where(
        and(
          eq(IL.externalId, entry.externalId),
          eq(IL.action, entry.action),
          eq(IL.ok, false),
          gte(IL.createdAt, new Date(Date.now() - 6 * 60 * 60 * 1000)),
        ),
      )
      .limit(1);
    if (recent) return;
  }
  await db.insert(IL).values(entry);
}

// ---------------------------------------------------------------------------
// 1) Wix products → wix_products
// ---------------------------------------------------------------------------

export async function syncWixProducts() {
  const startedAt = new Date();
  try {
    const items = await queryInventoryItems();
    for (const it of items) {
      const values = {
        inventoryItemId: it.id,
        productId: it.productId,
        variantId: it.variantId ?? null,
        name: it.product?.name ?? null,
        sku: it.product?.variantSku?.trim() || null,
        trackQuantity: Boolean(it.trackQuantity),
        quantity: it.trackQuantity ? (it.quantity ?? 0) : null,
        inStock: it.trackQuantity ? (it.quantity ?? 0) > 0 : Boolean(it.inStock),
        availability: it.availabilityStatus ?? null,
        status: "ACTIVE",
        lastSeenAt: startedAt,
      };
      await db.insert(W).values(values).onConflictDoUpdate({ target: W.inventoryItemId, set: values });
    }
    await db.update(W).set({ status: "REMOVED" }).where(and(eq(W.status, "ACTIVE"), lt(W.lastSeenAt, startedAt)));
    await logSync("WIX", "products", startedAt, { ok: true, count: items.length });
    return { ok: true as const, count: items.length };
  } catch (e) {
    await logSync("WIX", "products", startedAt, { ok: false, message: errMsg(e) }).catch(() => {});
    return { ok: false as const, error: errMsg(e) };
  }
}

// ---------------------------------------------------------------------------
// 2) Give every live listing / product a unit; auto-pair one-to-one matches
// ---------------------------------------------------------------------------

async function liveEbayListings() {
  return db
    .select({ id: L.id, sku: L.externalSku, title: L.title })
    .from(L)
    .innerJoin(A, eq(L.channelAccountId, A.id))
    .where(and(eq(A.channel, "EBAY"), eq(L.status, "ACTIVE")));
}

async function liveWixProducts() {
  return db
    .select({ id: W.inventoryItemId, sku: W.sku, name: W.name })
    .from(W)
    .where(eq(W.status, "ACTIVE"));
}

export async function assignUnits() {
  const ebay = await liveEbayListings();
  const wix = await liveWixProducts();
  const all = await db.select().from(U);
  const byEbay = new Map(all.filter((u) => u.ebayListingId).map((u) => [u.ebayListingId!, u]));
  const byWix = new Map(all.filter((u) => u.wixItemId).map((u) => [u.wixItemId!, u]));
  const byNo = new Map(all.map((u) => [u.unitNo, u]));

  const created: number[] = [];
  let paired = 0;

  // a) A new listing/product that already carries a unit number joins that unit,
  //    but only if the unit is still available and has no link on that channel.
  //    (A copied listing — eBay "Sell similar" copies the custom label — gets a new unit instead.)
  for (const l of ebay) {
    if (byEbay.has(l.id)) continue;
    const no = unitNoFromSku(l.sku);
    const u = no != null ? byNo.get(no) : undefined;
    if (u && u.status === "AVAILABLE" && !u.ebayListingId && sameBase(u.baseSku ?? "", baseSku(l.sku) ?? "")) {
      await db.update(U).set({ ebayListingId: l.id }).where(eq(U.id, u.id));
      u.ebayListingId = l.id;
      byEbay.set(l.id, u);
    }
  }
  for (const w of wix) {
    if (byWix.has(w.id)) continue;
    const no = unitNoFromSku(w.sku);
    const u = no != null ? byNo.get(no) : undefined;
    if (u && u.status === "AVAILABLE" && !u.wixItemId && sameBase(u.baseSku ?? "", baseSku(w.sku) ?? "")) {
      await db.update(U).set({ wixItemId: w.id }).where(eq(U.id, u.id));
      u.wixItemId = w.id;
      byWix.set(w.id, u);
    }
  }

  // b) Auto-pair: a part number that appears exactly once on eBay AND exactly once on Wix
  const key = (s: string | null) => baseSku(s)?.toUpperCase() ?? null;
  const ebayByBase = new Map<string, typeof ebay>();
  for (const l of ebay) {
    const k = key(l.sku);
    if (k) ebayByBase.set(k, [...(ebayByBase.get(k) ?? []), l]);
  }
  const wixByBase = new Map<string, typeof wix>();
  for (const w of wix) {
    const k = key(w.sku);
    if (k) wixByBase.set(k, [...(wixByBase.get(k) ?? []), w]);
  }
  for (const [k, ls] of ebayByBase) {
    const ws = wixByBase.get(k);
    if (ls.length !== 1 || ws?.length !== 1) continue;
    const l = ls[0];
    const w = ws[0];
    const ue = byEbay.get(l.id);
    const uw = byWix.get(w.id);
    if (ue && uw && ue.id === uw.id) continue; // already together
    // Never re-pair something you split by hand, and never touch sold units
    if ([ue, uw].some((u) => u && (u.pairedBy === "SPLIT" || u.status !== "AVAILABLE"))) continue;
    if (ue?.wixItemId || uw?.ebayListingId) continue; // one side is already paired with something else

    if (ue && uw) {
      // Both have single-channel units: keep the eBay one, retire the Wix one
      await db.update(U).set({ wixItemId: null }).where(eq(U.id, uw.id));
      await db.delete(U).where(eq(U.id, uw.id));
      await db.update(U).set({ wixItemId: w.id, pairedBy: "AUTO" }).where(eq(U.id, ue.id));
      byWix.set(w.id, ue);
    } else if (ue) {
      await db.update(U).set({ wixItemId: w.id, pairedBy: "AUTO" }).where(eq(U.id, ue.id));
      byWix.set(w.id, ue);
    } else if (uw) {
      await db.update(U).set({ ebayListingId: l.id, pairedBy: "AUTO" }).where(eq(U.id, uw.id));
      byEbay.set(l.id, uw);
    } else {
      const [u] = await db
        .insert(U)
        .values({ baseSku: baseSku(l.sku), title: l.title, ebayListingId: l.id, wixItemId: w.id, pairedBy: "AUTO" })
        .returning();
      byEbay.set(l.id, u);
      byWix.set(w.id, u);
      created.push(u.unitNo);
    }
    paired++;
    const u = byEbay.get(l.id)!;
    await logInventory({ unitId: u.id, unitNo: u.unitNo, action: "PAIRED", title: l.title, note: "Paired automatically — part number appears once on each channel" });
  }

  // c) Everything still without a unit gets its own
  for (const l of ebay) {
    if (byEbay.has(l.id)) continue;
    const [u] = await db.insert(U).values({ baseSku: baseSku(l.sku), title: l.title, ebayListingId: l.id }).returning();
    byEbay.set(l.id, u);
    created.push(u.unitNo);
  }
  for (const w of wix) {
    if (byWix.has(w.id)) continue;
    const [u] = await db.insert(U).values({ baseSku: baseSku(w.sku), title: w.name, wixItemId: w.id }).returning();
    byWix.set(w.id, u);
    created.push(u.unitNo);
  }
  return { created: created.length, paired };
}

// ---------------------------------------------------------------------------
// 3) Sold units close their partner listing
// ---------------------------------------------------------------------------

export type CloseSummary = { ebayEnded: number; wixOutOfStock: number; failed: number; needsYou: number; errors: string[] };

export async function closeSoldUnits(unitIds?: string[]): Promise<CloseSummary> {
  const out: CloseSummary = { ebayEnded: 0, wixOutOfStock: 0, failed: 0, needsYou: 0, errors: [] };
  const where = unitIds?.length
    ? and(eq(U.status, "SOLD"), eq(U.closeDone, false), inArray(U.id, unitIds))
    : and(eq(U.status, "SOLD"), eq(U.closeDone, false));
  const sold = await db.select().from(U).where(where).orderBy(asc(U.soldAt));

  for (const u of sold) {
    let allDone = true;

    // eBay
    if (u.ebayListingId) {
      const [l] = await db.select().from(L).where(eq(L.id, u.ebayListingId));
      if (l && l.status === "ACTIVE") {
        if (l.listingType !== "FixedPriceItem" || l.hasVariations) {
          out.needsYou++;
          await logInventory({
            unitId: u.id,
            unitNo: u.unitNo,
            channel: "EBAY",
            action: "SKIPPED",
            externalId: l.externalId,
            title: l.title,
            ok: false,
            note: l.listingType !== "FixedPriceItem" ? "Auction — end it yourself on eBay" : "Listing has variations — end it yourself on eBay",
          });
        } else {
          try {
            await endFixedPriceItem(l.externalId); // "already ended" counts as done
            await db.update(L).set({ status: "ENDED" }).where(eq(L.id, l.id));
            out.ebayEnded++;
            await logInventory({ unitId: u.id, unitNo: u.unitNo, channel: "EBAY", action: "EBAY_ENDED", externalId: l.externalId, title: l.title, note: `${unitLabel(u.unitNo)} sold` });
          } catch (e) {
            allDone = false;
            out.failed++;
            out.errors.push(`eBay ${l.externalId}: ${errMsg(e)}`);
            await logInventory({ unitId: u.id, unitNo: u.unitNo, channel: "EBAY", action: "FAILED", externalId: l.externalId, title: l.title, ok: false, note: `Couldn't end listing: ${errMsg(e)}` });
          }
        }
      }
    }

    // Wix
    if (u.wixItemId && wixConfigured()) {
      const [w] = await db.select().from(W).where(eq(W.inventoryItemId, u.wixItemId));
      const available = w && w.status === "ACTIVE" && (w.trackQuantity ? (w.quantity ?? 0) > 0 : w.inStock === true);
      if (w && available) {
        let r: { ok: boolean; error?: string };
        try {
          [r] = await markOutOfStock([{ inventoryItemId: w.inventoryItemId, productId: w.productId }]);
        } catch (e) {
          r = { ok: false, error: errMsg(e) };
        }
        if (r?.ok) {
          await db.update(W).set(w.trackQuantity ? { quantity: 0, inStock: false } : { inStock: false }).where(eq(W.inventoryItemId, w.inventoryItemId));
          out.wixOutOfStock++;
          await logInventory({ unitId: u.id, unitNo: u.unitNo, channel: "WIX", action: "WIX_OUT_OF_STOCK", externalId: w.productId, title: w.name, note: `${unitLabel(u.unitNo)} sold` });
        } else {
          allDone = false;
          out.failed++;
          out.errors.push(`Wix ${w.name}: ${r?.error}`);
          await logInventory({ unitId: u.id, unitNo: u.unitNo, channel: "WIX", action: "FAILED", externalId: w.productId, title: w.name, ok: false, note: `Couldn't mark out of stock: ${r?.error}` });
        }
      }
    } else if (u.wixItemId && !wixConfigured()) {
      allDone = false; // will close once the website is connected
    }

    if (allDone) await db.update(U).set({ closeDone: true }).where(eq(U.id, u.id));
  }
  return out;
}

// ---------------------------------------------------------------------------
// 4) Write unit numbers onto eBay custom labels and Wix SKUs
// ---------------------------------------------------------------------------

export async function writeUnitSkus(budgetMs = 150_000) {
  const t0 = Date.now();
  const res = { ebay: 0, wix: 0, failed: 0, remaining: 0 };
  const avail = await db.select().from(U).where(eq(U.status, "AVAILABLE")).orderBy(asc(U.unitNo));

  for (const u of avail) {
    // Each channel keeps its OWN part number; only the unit number is added.
    // (eBay "A2059068205KZ-U0005" and website "A2059068205-U0005" are the same unit.)
    const wantFor = (current: string | null, max: number) => unitSku(baseSku(current) ?? u.baseSku, u.unitNo, max);

    if (u.ebayListingId) {
      const [l] = await db.select().from(L).where(eq(L.id, u.ebayListingId));
      const want = l ? wantFor(l.externalSku, EBAY_MAX_SKU) : "";
      const writable = l && l.status === "ACTIVE" && l.listingType === "FixedPriceItem" && !l.hasVariations;
      if (writable && (l.externalSku ?? "").trim() !== want) {
        if (Date.now() - t0 > budgetMs) {
          res.remaining++;
        } else {
          try {
            await reviseItemSku(l.externalId, want);
            await db.update(L).set({ externalSku: want }).where(eq(L.id, l.id));
            res.ebay++;
            await logInventory({ unitId: u.id, unitNo: u.unitNo, channel: "EBAY", action: "SKU_WRITTEN", externalId: l.externalId, title: l.title, note: `Custom label ${l.externalSku ?? "(none)"} → ${want}` });
          } catch (e) {
            res.failed++;
            await logInventory({ unitId: u.id, unitNo: u.unitNo, channel: "EBAY", action: "FAILED", externalId: l.externalId, title: l.title, ok: false, note: `Couldn't write ${want} to the custom label: ${errMsg(e)}` });
          }
        }
      }
    }

    if (u.wixItemId && wixConfigured()) {
      const [w] = await db.select().from(W).where(eq(W.inventoryItemId, u.wixItemId));
      // Not shortened: if part number + unit number is over Wix's limit, you shorten it on Wix yourself
      const want = w ? unitSku(baseSku(w.sku) ?? u.baseSku, u.unitNo, Infinity) : "";
      if (w && w.status === "ACTIVE" && (w.sku ?? "").trim() !== want && want.length > WIX_MAX_SKU) {
        const label = unitLabel(u.unitNo);
        await logInventory({
          unitId: u.id,
          unitNo: u.unitNo,
          channel: "WIX",
          action: "SKIPPED",
          externalId: w.productId,
          title: w.name,
          ok: false,
          note: `SKU too long for Wix with the unit number added (${want.length} of max ${WIX_MAX_SKU}). Shorten "${baseSku(w.sku) ?? ""}" on Wix to ${WIX_MAX_SKU - label.length - 1} characters or fewer`,
        });
      } else if (w && w.status === "ACTIVE" && (w.sku ?? "").trim() !== want) {
        if (Date.now() - t0 > budgetMs) {
          res.remaining++;
        } else {
          try {
            await updateVariantSku(w.productId, w.variantId, want);
            await db.update(W).set({ sku: want }).where(eq(W.inventoryItemId, w.inventoryItemId));
            res.wix++;
            await logInventory({ unitId: u.id, unitNo: u.unitNo, channel: "WIX", action: "SKU_WRITTEN", externalId: w.productId, title: w.name, note: `SKU ${w.sku ?? "(none)"} → ${want}` });
          } catch (e) {
            res.failed++;
            await logInventory({ unitId: u.id, unitNo: u.unitNo, channel: "WIX", action: "FAILED", externalId: w.productId, title: w.name, ok: false, note: `Couldn't write ${want} as the SKU: ${errMsg(e)}` });
          }
        }
      }
    }
  }
  return res;
}

// ---------------------------------------------------------------------------
// Orchestration
// ---------------------------------------------------------------------------

/** Runs after every order sync (every 5 minutes) and from the Inventory page. */
export async function runInventorySync() {
  if (!(await getSetting<boolean>(INVENTORY_SETTINGS.enabled, true))) {
    return { skippedReason: "Inventory sync is switched off" };
  }
  if (!(await acquireLock(INVENTORY_SETTINGS.lock, 10))) {
    return { skippedReason: "Another inventory sync is already running" };
  }
  try {
    const ebay = await syncEbayListings();
    const wix = wixConfigured() ? await syncWixProducts() : { ok: false as const, error: "Website not connected" };
    const units = await assignUnits();
    const closed = await closeSoldUnits(); // before anything slower
    const skus = await writeUnitSkus();
    if (closed.ebayEnded || closed.wixOutOfStock || closed.failed) {
      await logSync("EBAY", "inventory", new Date(), {
        ok: closed.failed === 0,
        count: closed.ebayEnded + closed.wixOutOfStock,
        message: `ended on eBay ${closed.ebayEnded}, out of stock on Wix ${closed.wixOutOfStock}, failed ${closed.failed}`,
      });
    }
    return { ebayListings: ebay, wixProducts: wix, units, closed, skus };
  } finally {
    await releaseLock(INVENTORY_SETTINGS.lock).catch(() => {});
  }
}

// ---------------------------------------------------------------------------
// Sales and manual actions
// ---------------------------------------------------------------------------

/** The exact unit an order line was bought from. */
export async function resolveUnitForLine(
  channel: "EBAY" | "WIX" | "MANUAL",
  externalItemId: string | null | undefined,
  sku: string | null | undefined,
): Promise<Unit | null> {
  // 1. The exact listing / product that was bought
  if (externalItemId && channel === "EBAY") {
    const [r] = await db
      .select({ u: U })
      .from(U)
      .innerJoin(L, eq(U.ebayListingId, L.id))
      .where(eq(L.externalId, externalItemId))
      .limit(1);
    if (r) return r.u;
  }
  if (externalItemId && channel === "WIX") {
    const [r] = await db
      .select({ u: U })
      .from(U)
      .innerJoin(W, eq(U.wixItemId, W.inventoryItemId))
      .where(eq(W.productId, externalItemId))
      .limit(1);
    if (r) return r.u;
  }
  // 2. The unit number in the SKU ("7493639-U0012")
  const no = unitNoFromSku(sku);
  if (no != null) {
    const [u] = await db.select().from(U).where(eq(U.unitNo, no)).limit(1);
    if (u) return u;
  }
  // 3. A part number with exactly one available unit (twins are never guessed)
  const base = baseSku(sku);
  if (base) {
    const candidates = await db
      .select()
      .from(U)
      .where(and(sql`upper(${U.baseSku}) = ${base.toUpperCase()}`, eq(U.status, "AVAILABLE")))
      .limit(2);
    if (candidates.length === 1) return candidates[0];
  }
  return null;
}

export async function markUnitSold(unit: Unit, via: "EBAY" | "WIX" | "MANUAL", ref: string, title?: string) {
  if (unit.status === "SOLD") return;
  await db
    .update(U)
    .set({ status: "SOLD", soldAt: new Date(), soldVia: via, soldRef: ref, closeDone: false })
    .where(eq(U.id, unit.id));
  await logInventory({
    unitId: unit.id,
    unitNo: unit.unitNo,
    channel: via === "MANUAL" ? null : via,
    action: "SOLD",
    title: title ?? unit.title,
    note: via === "MANUAL" ? `${unitLabel(unit.unitNo)} marked sold / out of stock on the Inventory page` : `${unitLabel(unit.unitNo)} sold (${ref})`,
  });
}

/** Back to available — status only. Nothing is re-listed on eBay or Wix (you do that yourself). */
export async function markUnitAvailable(unitId: string) {
  const [u] = await db.select().from(U).where(eq(U.id, unitId));
  if (!u) throw new Error("Unit not found");
  await db.update(U).set({ status: "AVAILABLE", soldAt: null, soldVia: null, soldRef: null, closeDone: true }).where(eq(U.id, unitId));
  await logInventory({ unitId, unitNo: u.unitNo, action: "AVAILABLE", title: u.title, note: `${unitLabel(u.unitNo)} marked available again — nothing changed on eBay or Wix` });
}

/** Pair an eBay-only unit with a Wix-only unit. The eBay unit's number is kept. */
export async function pairUnits(ebayUnitId: string, wixUnitId: string) {
  const [e] = await db.select().from(U).where(eq(U.id, ebayUnitId));
  const [w] = await db.select().from(U).where(eq(U.id, wixUnitId));
  if (!e || !w) throw new Error("Unit not found");
  if (!e.ebayListingId || e.wixItemId) throw new Error(`${unitLabel(e.unitNo)} isn't an eBay-only unit`);
  if (!w.wixItemId || w.ebayListingId) throw new Error(`${unitLabel(w.unitNo)} isn't a website-only unit`);
  if (e.status !== "AVAILABLE" || w.status !== "AVAILABLE") throw new Error("Only available units can be paired");
  const wixItemId = w.wixItemId;
  await db.update(U).set({ wixItemId: null }).where(eq(U.id, w.id));
  await db.delete(U).where(eq(U.id, w.id));
  await db.update(U).set({ wixItemId, pairedBy: "MANUAL", baseSku: e.baseSku ?? w.baseSku }).where(eq(U.id, e.id));
  await logInventory({ unitId: e.id, unitNo: e.unitNo, action: "PAIRED", title: e.title, note: `Paired by you: ${unitLabel(w.unitNo)} (website) is now ${unitLabel(e.unitNo)}` });
  return writeUnitSkus(30_000);
}

/** Split a paired unit: the website product gets a new unit number. Never auto-paired again. */
export async function unpairUnit(unitId: string) {
  const [u] = await db.select().from(U).where(eq(U.id, unitId));
  if (!u?.ebayListingId || !u.wixItemId) throw new Error("This unit isn't paired");
  const wixItemId = u.wixItemId;
  await db.update(U).set({ wixItemId: null, pairedBy: "SPLIT" }).where(eq(U.id, u.id));
  const [w] = await db.select({ name: W.name, sku: W.sku }).from(W).where(eq(W.inventoryItemId, wixItemId));
  const [nu] = await db
    .insert(U)
    .values({ baseSku: u.baseSku ?? baseSku(w?.sku), title: w?.name ?? u.title, wixItemId, pairedBy: "SPLIT", status: u.status })
    .returning();
  await logInventory({ unitId: u.id, unitNo: u.unitNo, action: "UNPAIRED", title: u.title, note: `Split: the website product is now ${unitLabel(nu.unitNo)}` });
  return writeUnitSkus(30_000);
}

export async function unitsWithoutLinks() {
  return db.select().from(U).where(and(isNull(U.ebayListingId), isNull(U.wixItemId)));
}
