/** Suggest which eBay-only and website-only units might be the same physical item. */

const compact = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, "");

function levenshtein(a: string, b: string) {
  if (Math.abs(a.length - b.length) > 2) return 99;
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++)
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length][b.length];
}

/**
 * Why two part numbers might be the same part — or null.
 * Only ever used to SUGGEST a pairing; nothing pairs until you click it.
 */
export function matchReason(a: string | null, b: string | null): string | null {
  if (!a || !b) return null;
  const ca = compact(a);
  const cb = compact(b);
  if (!ca || !cb) return null;
  if (ca === cb) return a.trim().toUpperCase() === b.trim().toUpperCase() ? "Same part number" : "Same apart from spaces or dashes";
  if (ca.length < 6 || cb.length < 6) return null;
  const [short, long] = ca.length <= cb.length ? [ca, cb] : [cb, ca];
  if (long.startsWith(short) && long.length - short.length <= 3) return "One has extra letters at the end";
  // Same-length all-digit numbers one digit apart are usually the OTHER SIDE
  // (BMW 7493639 = left, 7493640 = right), so never suggest those.
  if (/^\d+$/.test(ca) && /^\d+$/.test(cb) && ca.length === cb.length) return null;
  if (levenshtein(ca, cb) === 1) return "One character different";
  return null;
}
