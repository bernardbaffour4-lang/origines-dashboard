import Link from "next/link";
import { format } from "date-fns";
import { Card, Empty } from "@/components/ui";
import {
  InventoryToggle,
  PairButton,
  PairByNumber,
  RefreshInventoryButton,
  UnitActions,
} from "@/components/inventory-controls";
import { formatGBP } from "@/lib/money";
import { getUnitsView, type UnitFilter, type UnitRow } from "@/lib/inventory/queries";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

const FILTERS: { key: UnitFilter; label: string }[] = [
  { key: "all", label: "All" },
  { key: "available", label: "Available" },
  { key: "paired", label: "On both" },
  { key: "ebay_only", label: "eBay only" },
  { key: "wix_only", label: "Website only" },
  { key: "sold", label: "Sold (30 days)" },
  { key: "attention", label: "Needs you" },
];

const ACTION_LABEL: Record<string, string> = {
  SKU_WRITTEN: "Unit number written",
  EBAY_ENDED: "Ended on eBay",
  WIX_OUT_OF_STOCK: "Out of stock on website",
  SOLD: "Sold",
  AVAILABLE: "Available again",
  PAIRED: "Paired",
  UNPAIRED: "Unpaired",
  SKIPPED: "Needs you",
  FAILED: "Failed",
};

export default async function InventoryPage({ searchParams }: { searchParams: Promise<{ f?: string; q?: string }> }) {
  const sp = await searchParams;
  const filter = (FILTERS.find((x) => x.key === sp.f)?.key ?? "all") as UnitFilter;
  const q = sp.q?.trim() || undefined;
  const v = await getUnitsView(filter, q);
  const s = v.stats;
  const counts: Partial<Record<UnitFilter, number>> = {
    available: s.units,
    paired: s.paired,
    ebay_only: s.ebayOnly,
    wix_only: s.wixOnly,
    sold: s.sold,
    attention: s.attention,
  };

  return (
    <div className="mx-auto max-w-7xl space-y-6">
      <header className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold">Inventory</h1>
          <p className="max-w-2xl text-sm text-muted">
            Every physical item has its own unit number (U0001…), written onto its eBay custom label and website SKU as
            <span className="font-mono"> part-number-U0001</span>. Identical twins stay separate. When a unit sells on
            either channel, its other listing is closed — eBay ended, website out of stock. Nothing re-opens by itself.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <InventoryToggle enabled={v.enabled} />
          <RefreshInventoryButton />
        </div>
      </header>

      {!v.wixConnected && (
        <div className="rounded-lg border border-amber-400/30 bg-amber-400/10 px-4 py-3 text-sm text-amber-100">
          Your website isn&apos;t connected yet, so only eBay listings get units. Add <code>WIX_API_KEY</code> and{" "}
          <code>WIX_SITE_ID</code> in Vercel to include it.
        </div>
      )}

      <div className="grid grid-cols-2 gap-3 sm:gap-4 md:grid-cols-4 lg:grid-cols-7">
        <Stat label="Available units" value={s.units} />
        <Stat label="On both" value={s.paired} />
        <Stat label="eBay only" value={s.ebayOnly} />
        <Stat label="Website only" value={s.wixOnly} />
        <Stat label="Sold (30 days)" value={s.sold} />
        <Stat label="Needs you" value={s.attention} tone={s.attention ? "warn" : undefined} />
        <Stat label="Numbers to write" value={s.skuPending} tone={s.skuPending ? "info" : undefined} />
      </div>

      {v.suggestions.length > 0 && (
        <Card title={`Pair these? (${v.suggestions.length})`}>
          <p className="-mt-2 mb-3 text-xs text-muted">
            These eBay items have a website item with the same or a similar part number, but they weren&apos;t paired
            automatically — there are twins, or the numbers differ slightly. Pick the website item that is the same
            physical part.
          </p>
          <ul className="space-y-3">
            {v.suggestions.map((g) => (
              <li key={g.ebayUnit.id} className="rounded-lg border border-line p-3">
                <div className="mb-2 text-sm">
                  <span className="mr-2 font-mono text-xs text-sky-300">{g.ebayUnit.label}</span>
                  <span className="mr-2 rounded bg-ebay/15 px-1.5 py-0.5 text-[11px] text-red-300">eBay</span>
                  {g.ebayUnit.title}
                  <span className="ml-2 font-mono text-[11px] text-muted">{g.ebayUnit.sku}</span>
                </div>
                <ul className="space-y-2 border-l border-line pl-3">
                  {g.candidates.map((c) => (
                    <li key={c.id} className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                      <div className="min-w-0 text-sm">
                        <span className="mr-2 font-mono text-xs text-sky-300">{c.label}</span>
                        <span className="mr-2 rounded bg-wix/15 px-1.5 py-0.5 text-[11px] text-amber-300">Website</span>
                        {c.title}
                        <div className="text-[11px] text-muted">
                          <span className="font-mono">{c.sku}</span> · {c.reason}
                        </div>
                      </div>
                      <PairButton ebayUnitId={g.ebayUnit.id} wixUnitId={c.id} label={`Same item — pair`} />
                    </li>
                  ))}
                </ul>
              </li>
            ))}
          </ul>
        </Card>
      )}

      <Card>
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap gap-1">
            {FILTERS.map((f) => (
              <Link
                key={f.key}
                href={`/inventory?f=${f.key}${q ? `&q=${encodeURIComponent(q)}` : ""}`}
                className={`rounded-md px-3 py-1.5 text-xs ${f.key === filter ? "bg-white/10 text-white" : "text-muted hover:bg-white/5"}`}
              >
                {f.label} {counts[f.key] != null && <span className="tabular text-muted">{counts[f.key]}</span>}
              </Link>
            ))}
          </div>
          <form action="/inventory" className="flex w-full gap-2 sm:w-auto">
            <input type="hidden" name="f" value={filter} />
            <input
              name="q"
              defaultValue={q}
              placeholder="Unit no., part no., title, item no."
              className="w-full rounded-md border border-line bg-ink px-3 py-1.5 text-sm outline-none focus:border-accent sm:w-72"
            />
          </form>
        </div>

        {v.rows.length === 0 ? (
          <Empty>{s.units + s.sold === 0 ? "No units yet — press “Sync now” to create them." : "No units match this filter."}</Empty>
        ) : (
          <ul className="space-y-3">
            {v.rows.map((r) => (
              <UnitCard key={r.id} r={r} wixConnected={v.wixConnected} />
            ))}
          </ul>
        )}
      </Card>

      <Card title="Activity">
        {v.log.length === 0 ? (
          <Empty>Nothing yet. Unit numbers written, sales, pairings and every listing closed will show here.</Empty>
        ) : (
          <ul className="divide-y divide-line text-sm">
            {v.log.map((l) => (
              <li key={l.id} className="flex flex-col gap-0.5 py-2 sm:flex-row sm:gap-3">
                <span className="shrink-0 tabular text-xs text-muted sm:w-28">{format(l.createdAt, "dd MMM HH:mm")}</span>
                <span className={`shrink-0 text-xs sm:w-44 ${l.ok ? "text-emerald-400" : "text-rose-400"}`}>
                  {ACTION_LABEL[l.action] ?? l.action}
                  {l.unitNo != null && <span className="ml-2 font-mono text-sky-300">U{String(l.unitNo).padStart(4, "0")}</span>}
                </span>
                <span className="min-w-0">
                  {l.title}
                  {l.note && <span className="block text-xs text-muted">{l.note}</span>}
                </span>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}

function UnitCard({ r, wixConnected }: { r: UnitRow; wixConnected: boolean }) {
  const sold = r.status === "SOLD";
  const closes: string[] = [];
  if (r.ebay?.live && r.ebay.closable) closes.push(`end eBay listing #${r.ebay.itemId}`);
  if (r.wix?.available && wixConnected) closes.push("mark the website product out of stock");
  const ebayOnly = !!r.ebay && !r.wix;
  const wixOnly = !!r.wix && !r.ebay;

  return (
    <li className={`min-w-0 rounded-lg border p-3 sm:p-4 ${r.attention ? "border-amber-400/40" : sold ? "border-line opacity-70" : "border-line"}`}>
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span className="rounded bg-sky-500/15 px-2 py-0.5 font-mono text-sm font-semibold text-sky-300">{r.label}</span>
            <span className="font-mono text-xs text-muted">{r.baseSku ?? "no part number"}</span>
            {sold ? (
              <span className="rounded bg-rose-500/15 px-2 py-0.5 text-[11px] text-rose-300">
                Sold{r.soldAt ? ` ${format(r.soldAt, "d MMM")}` : ""}
              </span>
            ) : (
              <span className="rounded bg-emerald-500/15 px-2 py-0.5 text-[11px] text-emerald-300">Available</span>
            )}
            {r.pairedBy === "AUTO" && <span className="text-[11px] text-muted">paired automatically</span>}
            {r.pairedBy === "MANUAL" && <span className="text-[11px] text-muted">paired by you</span>}
          </div>
          <div className="mt-1 line-clamp-2 font-medium">{r.title}</div>
          {sold && r.soldRef && <div className="text-xs text-muted">{r.soldRef}</div>}
          {r.attention && <div className="mt-1 text-xs text-amber-300">{r.attention}</div>}
          {r.skuPending && !r.attention && (
            <div className="mt-1 text-xs text-sky-300">
              Unit number <span className="font-mono">{r.label}</span> will be added to the SKU on the next sync
            </div>
          )}
        </div>
        <UnitActions unitId={r.id} status={r.status} paired={!!r.ebay && !!r.wix} closes={closes} />
      </div>

      <div className="mt-3 grid grid-cols-[minmax(0,1fr)] gap-3 md:grid-cols-2">
        <div className="min-w-0">
          <div className="mb-1 text-[11px] uppercase tracking-wider text-red-300">eBay</div>
          {r.ebay ? (
            <div className="flex items-center justify-between gap-2 text-sm">
              <a href={r.ebay.viewUrl ?? "#"} target="_blank" rel="noreferrer" className="min-w-0 truncate font-mono text-xs hover:text-accent">
                #{r.ebay.itemId} <span className="text-muted">· {r.ebay.sku ?? "no custom label"}</span>
              </a>
              <span className="flex shrink-0 items-center gap-2 text-xs">
                {r.ebay.price && <span className="tabular">{formatGBP(r.ebay.price)}</span>}
                <span className={r.ebay.live ? "text-emerald-400" : "text-muted"}>{r.ebay.live ? "Live" : "Ended"}</span>
                {r.ebay.live && !r.ebay.closable && <span className="text-amber-300" title="Auction or variations — end it yourself">manual</span>}
              </span>
            </div>
          ) : (
            <div className="text-xs text-muted">Not on eBay</div>
          )}
        </div>
        <div className="min-w-0">
          <div className="mb-1 text-[11px] uppercase tracking-wider text-amber-300">Website</div>
          {!wixConnected ? (
            <div className="text-xs text-muted">Website not connected</div>
          ) : r.wix ? (
            <div className="flex items-center justify-between gap-2 text-sm">
              <span className="min-w-0 truncate text-xs">
                {r.wix.name} <span className="font-mono text-muted">· {r.wix.sku ?? "no SKU"}</span>
              </span>
              <span className={`shrink-0 text-xs ${r.wix.available ? "text-emerald-400" : "text-muted"}`}>
                {r.wix.available ? "In stock" : "Out of stock"}
              </span>
            </div>
          ) : (
            <div className="text-xs text-muted">Not on the website</div>
          )}
        </div>
      </div>

      {!sold && (ebayOnly || wixOnly) && wixConnected && (
        <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-line pt-3 text-xs text-muted">
          Same physical item as {ebayOnly ? "a website" : "an eBay"} unit?
          <PairByNumber unitId={r.id} placeholder="U0045" />
        </div>
      )}
    </li>
  );
}

function Stat({ label, value, tone }: { label: string; value: number; tone?: "warn" | "info" }) {
  return (
    <div className="min-w-0 rounded-xl border border-line bg-panel p-3 sm:p-4">
      <div className="text-[11px] uppercase tracking-wider text-muted">{label}</div>
      <div className={`mt-1 text-2xl font-semibold tabular ${tone === "warn" ? "text-amber-300" : tone === "info" ? "text-sky-300" : ""}`}>
        {value}
      </div>
    </div>
  );
}
