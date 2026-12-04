import { NextRequest, NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { db, schema } from "@/db";
import {
  INVENTORY_SETTINGS,
  closeSoldUnits,
  markUnitAvailable,
  markUnitSold,
  pairUnits,
  runInventorySync,
  unpairUnit,
} from "@/lib/inventory/sync";
import { setSetting } from "@/lib/settings";
import { unitNoFromSku } from "@/lib/sku";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

type Body =
  | { action: "sold"; unitId: string }
  | { action: "available"; unitId: string }
  | { action: "pair"; ebayUnitId: string; wixUnitId: string }
  | { action: "pairByNumber"; unitId: string; other: string }
  | { action: "unpair"; unitId: string }
  | { action: "refresh" }
  | { action: "enabled"; enabled: boolean };

const U = schema.units;

/** All Inventory page actions. Covered by the dashboard login (middleware). */
export async function POST(req: NextRequest) {
  const body = (await req.json().catch(() => null)) as Body | null;
  if (!body?.action) return NextResponse.json({ error: "Missing action" }, { status: 400 });

  try {
    switch (body.action) {
      case "sold": {
        const [u] = await db.select().from(U).where(eq(U.id, body.unitId));
        if (!u) return NextResponse.json({ error: "Unit not found" }, { status: 404 });
        await markUnitSold(u, "MANUAL", "Inventory page");
        return NextResponse.json({ result: await closeSoldUnits([u.id]) });
      }
      case "available":
        await markUnitAvailable(body.unitId);
        return NextResponse.json({ ok: true });
      case "pair":
        return NextResponse.json({ result: await pairUnits(body.ebayUnitId, body.wixUnitId) });
      case "pairByNumber": {
        // "U0045", "u45" or "45"
        const no = unitNoFromSku(`U${body.other.trim().replace(/^u/i, "").padStart(4, "0")}`);
        if (no == null) return NextResponse.json({ error: "Enter a unit number like U0045" }, { status: 400 });
        const [me] = await db.select().from(U).where(eq(U.id, body.unitId));
        const [other] = await db.select().from(U).where(eq(U.unitNo, no));
        if (!me || !other) return NextResponse.json({ error: `No unit U${String(no).padStart(4, "0")}` }, { status: 404 });
        const [e, w] = me.ebayListingId ? [me, other] : [other, me];
        return NextResponse.json({ result: await pairUnits(e.id, w.id) });
      }
      case "unpair":
        return NextResponse.json({ result: await unpairUnit(body.unitId) });
      case "refresh":
        return NextResponse.json(await runInventorySync());
      case "enabled":
        await setSetting(INVENTORY_SETTINGS.enabled, Boolean(body.enabled));
        return NextResponse.json({ enabled: Boolean(body.enabled) });
    }
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 400 });
  }
  return NextResponse.json({ error: "Unknown action" }, { status: 400 });
}
