/**
 * SKU helpers.
 *
 * Every physical item (unit) gets a number like U0012, written onto its eBay
 * custom label and Wix SKU as "<part number>-U0012", e.g. "7493639-U0012".
 * Pricing and Sales insights work on the part number, so they call baseSku().
 */

export const EBAY_MAX_SKU = 50; // eBay custom label limit
export const WIX_MAX_SKU = 40; // Wix Stores variant SKU limit

/** "7493639-U0012" → "7493639". Plain SKUs are returned trimmed. */
export function baseSku(s: string | null | undefined): string | null {
  const t = (s ?? "").trim();
  if (!t) return null;
  if (/^U\d{4,}$/i.test(t)) return null; // a unit number on its own (item had no part number)
  return t.replace(/-U\d{4,}$/i, "").trim() || null;
}

/** "7493639-U0012" → 12, "U0012" → 12. null when the SKU carries no unit number. */
export function unitNoFromSku(s: string | null | undefined): number | null {
  const m = (s ?? "").trim().match(/(?:^|-)U(\d{4,})$/i);
  return m ? parseInt(m[1], 10) : null;
}

export const unitLabel = (unitNo: number) => `U${String(unitNo).padStart(4, "0")}`;

/** The SKU written to eBay and Wix for a unit. A long part number is shortened to fit the channel's limit. */
export function unitSku(base: string | null, unitNo: number, maxLength = EBAY_MAX_SKU) {
  const label = unitLabel(unitNo);
  if (!base) return label;
  const room = maxLength - label.length - 1;
  return `${base.slice(0, room).trim()}-${label}`;
}

/** Compare part numbers loosely: trimmed, upper case. */
export const sameBase = (a: string | null, b: string | null) =>
  !!a && !!b && a.trim().toUpperCase() === b.trim().toUpperCase();

/** Postgres pattern for baseSku(), for queries that group by part number. A fixed literal (never user input). */
export const BASE_SKU_REGEX = "-U[0-9]{4,}$";
