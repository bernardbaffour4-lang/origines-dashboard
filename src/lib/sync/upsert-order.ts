import { eq, sql } from "drizzle-orm";
import { db, schema } from "@/db";
import type { ChannelName, OrderStatus } from "@/db/schema";
import { markUnitSold, resolveUnitForLine } from "@/lib/inventory/sync";

export type NormalisedOrder = {
  channel: ChannelName;
  channelAccountId: string;
  externalId: string;
  orderNumber?: string | null;
  status: OrderStatus;
  buyerName?: string | null;
  buyerUsername?: string | null;
  buyerEmail?: string | null;
  shipName?: string | null;
  shipLine1?: string | null;
  shipLine2?: string | null;
  shipCity?: string | null;
  shipPostcode?: string | null;
  shipCountry?: string | null;
  currency: string;
  subtotal: string;
  shippingCharged: string;
  tax: string;
  total: string;
  dispatchBy?: Date | null;
  placedAt: Date;
  paidAt?: Date | null;
  shippedAt?: Date | null;
  raw?: unknown;
  items: {
    externalLineId?: string | null;
    externalItemId?: string | null; // eBay item number / Wix product ID
    externalSku?: string | null;
    title: string;
    quantity: number;
    unitPrice: string;
  }[];
  fees?: { type: string; amount: string }[];
};

/**
 * Insert or update one order from any channel.
 * - Each line is matched to the exact unit (physical item) it was bought from:
 *   the eBay item number / Wix product, then the unit number in the SKU.
 * - The first time an order is seen (and isn't cancelled), those units are
 *   marked SOLD — the inventory sync then closes their other listing.
 * Returns true if the order was new.
 */
export async function upsertOrder(o: NormalisedOrder): Promise<boolean> {
  const { items, fees, ...orderFields } = o;

  // Resolve units first (outside the transaction; one query at a time)
  const units: Awaited<ReturnType<typeof resolveUnitForLine>>[] = [];
  for (const i of items) units.push(await resolveUnitForLine(o.channel, i.externalItemId, i.externalSku));

  const inserted = await db.transaction(async (tx) => {
    const [row] = await tx
      .insert(schema.orders)
      .values({ ...orderFields, raw: o.raw ?? null })
      .onConflictDoUpdate({
        target: [schema.orders.channelAccountId, schema.orders.externalId],
        set: {
          status: orderFields.status,
          buyerName: orderFields.buyerName,
          buyerEmail: orderFields.buyerEmail,
          shipName: orderFields.shipName,
          shipLine1: orderFields.shipLine1,
          shipLine2: orderFields.shipLine2,
          shipCity: orderFields.shipCity,
          shipPostcode: orderFields.shipPostcode,
          shipCountry: orderFields.shipCountry,
          subtotal: orderFields.subtotal,
          shippingCharged: orderFields.shippingCharged,
          tax: orderFields.tax,
          total: orderFields.total,
          dispatchBy: orderFields.dispatchBy,
          paidAt: orderFields.paidAt,
          shippedAt: orderFields.shippedAt,
          raw: o.raw ?? null,
          updatedAt: new Date(),
        },
      })
      // xmax = 0 only on a fresh insert — tells us whether the row is new
      .returning({ id: schema.orders.id, inserted: sql<boolean>`(xmax = 0)` });

    // Replace line items and fees (cheap, keeps them in sync with the channel)
    await tx.delete(schema.orderItems).where(eq(schema.orderItems.orderId, row.id));
    if (items.length) {
      await tx.insert(schema.orderItems).values(
        items.map((i) => ({ ...i, orderId: row.id })),
      );
    }
    if (fees) {
      await tx.delete(schema.fees).where(eq(schema.fees.orderId, row.id));
      if (fees.length) {
        await tx.insert(schema.fees).values(fees.map((f) => ({ ...f, orderId: row.id })));
      }
    }
    return row.inserted;
  });

  // New, live order → those exact units are sold
  if (inserted && o.status !== "CANCELLED" && o.status !== "REFUNDED") {
    for (const [idx, i] of items.entries()) {
      const unit = units[idx];
      if (unit) await markUnitSold(unit, o.channel, `${o.channel === "EBAY" ? "eBay" : "Website"} order ${o.orderNumber ?? o.externalId}`, i.title);
    }
  }
  return inserted;
}

export async function logSync(
  channel: ChannelName,
  job: string,
  startedAt: Date,
  result: { ok: boolean; count?: number; message?: string },
) {
  await db.insert(schema.syncLogs).values({
    channel,
    job,
    startedAt,
    endedAt: new Date(),
    ok: result.ok,
    count: result.count ?? 0,
    message: result.message,
  });
}
