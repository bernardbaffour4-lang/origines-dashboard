import { NextRequest, NextResponse } from "next/server";
import { syncEbayOrders } from "@/lib/ebay/orders";
import { syncWixOrders } from "@/lib/wix/orders";
import { runInventorySync } from "@/lib/inventory/sync";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/**
 * Runs all channel syncs, then the inventory sync (sold-out parts are ended on
 * eBay and marked out of stock on Wix). Vercel Cron calls it every 5 minutes with:
 *   Authorization: Bearer <CRON_SECRET>
 * The "Sync now" button in the dashboard calls it too (it is covered by
 * the dashboard login).
 */
export async function GET(req: NextRequest) {
  return run(req);
}
export async function POST(req: NextRequest) {
  return run(req);
}

async function run(req: NextRequest) {
  const only = req.nextUrl.searchParams.get("channel");
  const results: Record<string, unknown> = {};
  if (!only || only === "ebay") results.ebay = await syncEbayOrders();
  if (!only || only === "wix") results.wix = await syncWixOrders();
  if (!only) results.inventory = await runInventorySync();
  return NextResponse.json(results);
}
