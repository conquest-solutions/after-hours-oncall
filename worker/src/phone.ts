/** Digits only, US numbers reduced to their last 10 digits. */
export function last10(raw: string | null | undefined): string {
  const d = (raw ?? "").replace(/\D/g, "");
  return d.length > 10 ? d.slice(-10) : d;
}

/** "(678) 680-3502" style tail used for Accelo text search, e.g. "680-3502". */
export function dashedTail(raw: string | null | undefined): string {
  const d = last10(raw);
  return d.length === 10 ? `${d.slice(3, 6)}-${d.slice(6)}` : "";
}

export function samePhone(a: string | null | undefined, b: string | null | undefined): boolean {
  const x = last10(a);
  return x.length === 10 && x === last10(b);
}

/** "2026-12-14T16:26:41Z" → "Mon Dec 14, 11:26 AM ET" (the office's time zone). */
export function easternTime(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return (
    d.toLocaleString("en-US", {
      timeZone: "America/New_York", weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit",
    }) + " ET"
  );
}
