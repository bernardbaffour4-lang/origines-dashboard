"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

async function post(body: unknown) {
  const res = await fetch("/api/inventory", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown> & { error?: string };
  if (!res.ok) throw new Error(data.error ?? `Failed (${res.status})`);
  return data;
}

/** Mark sold / available, unpair — with a preview of what will close. */
export function UnitActions({
  unitId,
  status,
  paired,
  closes,
}: {
  unitId: string;
  status: "AVAILABLE" | "SOLD";
  paired: boolean;
  closes: string[]; // what marking sold will close, e.g. ["end eBay listing #123"]
}) {
  const router = useRouter();
  const [confirm, setConfirm] = useState<"sold" | "unpair" | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function run(body: unknown, done: string) {
    setBusy(true);
    setError(null);
    try {
      const d = await post(body);
      const r = d.result as { ebayEnded?: number; wixOutOfStock?: number; failed?: number } | undefined;
      const parts = [];
      if (r?.ebayEnded) parts.push(`ended on eBay`);
      if (r?.wixOutOfStock) parts.push(`out of stock on the website`);
      if (r?.failed) parts.push(`${r.failed} failed — see activity`);
      setMsg(parts.length ? `${done}: ${parts.join(", ")}` : done);
      setConfirm(null);
      router.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col items-end gap-1 text-xs">
      {confirm === "sold" ? (
        <div className="flex flex-wrap items-center justify-end gap-2">
          <span className="text-amber-200">
            {closes.length ? `This will ${closes.join(" and ")}.` : "Nothing is live to close."}
          </span>
          <button onClick={() => run({ action: "sold", unitId }, "Marked sold")} disabled={busy} className="rounded-md bg-rose-600 px-2.5 py-1 font-medium text-white disabled:opacity-50">
            {busy ? "Working…" : "Yes, mark sold"}
          </button>
          <button onClick={() => setConfirm(null)} className="rounded-md border border-line px-2.5 py-1">
            Cancel
          </button>
        </div>
      ) : confirm === "unpair" ? (
        <div className="flex flex-wrap items-center justify-end gap-2">
          <span className="text-amber-200">The website product gets its own unit number (its SKU is rewritten).</span>
          <button onClick={() => run({ action: "unpair", unitId }, "Unpaired")} disabled={busy} className="rounded-md bg-accent px-2.5 py-1 font-medium text-white disabled:opacity-50">
            {busy ? "Working…" : "Yes, unpair"}
          </button>
          <button onClick={() => setConfirm(null)} className="rounded-md border border-line px-2.5 py-1">
            Cancel
          </button>
        </div>
      ) : (
        <div className="flex flex-wrap justify-end gap-2">
          {status === "AVAILABLE" ? (
            <button onClick={() => setConfirm("sold")} className="rounded-md border border-line px-2.5 py-1.5 hover:bg-white/5">
              Mark sold / out of stock
            </button>
          ) : (
            <button
              onClick={() => run({ action: "available", unitId }, "Marked available — relist it yourself")}
              disabled={busy}
              className="rounded-md border border-line px-2.5 py-1.5 hover:bg-white/5 disabled:opacity-50"
            >
              Mark available again
            </button>
          )}
          {paired && status === "AVAILABLE" && (
            <button onClick={() => setConfirm("unpair")} className="rounded-md border border-line px-2.5 py-1.5 text-muted hover:bg-white/5">
              Unpair
            </button>
          )}
        </div>
      )}
      {msg && <span className="text-emerald-400">{msg}</span>}
      {error && <span className="text-rose-400">{error}</span>}
    </div>
  );
}

/** Pair this single-channel unit with another by typing its unit number. */
export function PairByNumber({ unitId, placeholder }: { unitId: string; placeholder: string }) {
  const router = useRouter();
  const [other, setOther] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <form
      className="flex flex-wrap items-center gap-2"
      onSubmit={async (e) => {
        e.preventDefault();
        if (!other.trim()) {
          setError("Enter a unit number");
          return;
        }
        setBusy(true);
        try {
          await post({ action: "pairByNumber", unitId, other });
          router.refresh();
        } catch (err) {
          setError(err instanceof Error ? err.message : String(err));
        } finally {
          setBusy(false);
        }
      }}
    >
      <input
        value={other}
        onChange={(e) => {
          setOther(e.target.value);
          setError(null);
        }}
        placeholder={placeholder}
        className="w-24 rounded-md border border-line bg-ink px-2 py-1 font-mono text-xs outline-none focus:border-accent"
      />
      <button disabled={busy} className="rounded-md border border-line px-2.5 py-1 text-xs hover:bg-white/5 disabled:opacity-50">
        Pair
      </button>
      {error && <span className="text-[11px] text-rose-400">{error}</span>}
    </form>
  );
}

export function PairButton({ ebayUnitId, wixUnitId, label }: { ebayUnitId: string; wixUnitId: string; label: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <span className="flex items-center gap-2">
      <button
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          try {
            await post({ action: "pair", ebayUnitId, wixUnitId });
            router.refresh();
          } catch (e) {
            setError(e instanceof Error ? e.message : String(e));
            setBusy(false);
          }
        }}
        className="shrink-0 rounded-md bg-accent px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50"
      >
        {busy ? "Pairing…" : label}
      </button>
      {error && <span className="text-[11px] text-rose-400">{error}</span>}
    </span>
  );
}

export function InventoryToggle({ enabled }: { enabled: boolean }) {
  const router = useRouter();
  const [on, setOn] = useState(enabled);
  const [busy, setBusy] = useState(false);
  return (
    <button
      onClick={async () => {
        setBusy(true);
        const next = !on;
        await post({ action: "enabled", enabled: next }).then(() => setOn(next)).catch(() => {});
        setBusy(false);
        router.refresh();
      }}
      disabled={busy}
      aria-pressed={on}
      className="flex items-center gap-3 rounded-md border border-line px-3 py-1.5 text-sm hover:bg-white/5 disabled:opacity-50"
    >
      <span className={`relative h-5 w-9 rounded-full transition ${on ? "bg-emerald-500" : "bg-white/15"}`}>
        <span className={`absolute top-0.5 h-4 w-4 rounded-full bg-white transition-all ${on ? "left-4.5" : "left-0.5"}`} />
      </span>
      Inventory sync: <strong>{on ? "ON" : "OFF"}</strong>
    </button>
  );
}

export function RefreshInventoryButton() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  return (
    <div className="flex items-center gap-3">
      {msg && <span className="max-w-xs truncate text-xs text-muted">{msg}</span>}
      <button
        onClick={async () => {
          setBusy(true);
          setMsg(null);
          try {
            const d = (await post({ action: "refresh" })) as {
              skippedReason?: string;
              units?: { created: number; paired: number };
              skus?: { ebay: number; wix: number; failed: number; remaining: number };
            };
            setMsg(
              d.skippedReason ??
                `${d.units?.created ?? 0} new units, ${d.units?.paired ?? 0} paired, ${(d.skus?.ebay ?? 0) + (d.skus?.wix ?? 0)} unit numbers written${
                  d.skus?.remaining ? ` (${d.skus.remaining} more next sync)` : ""
                }`,
            );
          } catch (e) {
            setMsg(e instanceof Error ? e.message : "Refresh failed");
          }
          setBusy(false);
          router.refresh();
        }}
        disabled={busy}
        className="rounded-md bg-accent px-3 py-1.5 text-sm font-medium text-white hover:bg-accent/90 disabled:opacity-50"
      >
        {busy ? "Syncing… (can take a few minutes)" : "Sync now"}
      </button>
    </div>
  );
}
