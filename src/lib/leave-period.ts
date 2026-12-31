/**
 * Leave days that fall inside a reporting period.
 *
 * A leave can straddle the period's edges (28 Mar – 3 Apr against an April
 * report), so totals must count only the overlapping days, not the leave's
 * full length. Days are counted the way leave applications count them:
 * calendar days, inclusive, with a half-day worth 0.5.
 */

const DAY = 86_400_000;
const toUtc = (d: string) => Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10));

export interface LeaveLike {
  leave_type: string;
  from_date: string; // YYYY-MM-DD
  to_date: string;
  days: number;
}

export function daysInPeriod(l: LeaveLike, from: string, to: string): number {
  const start = Math.max(toUtc(l.from_date), toUtc(from));
  const end = Math.min(toUtc(l.to_date), toUtc(to));
  if (end < start) return 0;
  if (l.leave_type === "half_day") return 0.5;
  const overlap = Math.round((end - start) / DAY) + 1;
  // Never report more than the leave itself recorded
  return Math.min(overlap, Number(l.days) || overlap);
}

/** Indian financial year containing a date: April to March */
export function financialYear(today = new Date()) {
  const y = today.getMonth() >= 3 ? today.getFullYear() : today.getFullYear() - 1;
  return { from: `${y}-04-01`, to: `${y + 1}-03-31`, label: `FY ${y}-${String(y + 1).slice(2)}` };
}
