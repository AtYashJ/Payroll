/** Dates are plain 'YYYY-MM-DD' strings in the store's local calendar. */
export function parts(date: string): [number, number, number] {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!m) throw new Error(`bad date: ${date}`);
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

export function assertFirstOfMonth(period: string): void {
  const [, , d] = parts(period);
  if (d !== 1) throw new Error(`period must be the 1st of a month, got ${period}`);
}

export function daysInMonth(period: string): number {
  const [y, m] = parts(period);
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

/** every date of the month, in order */
export function monthDates(period: string): string[] {
  const [y, m] = parts(period);
  const n = daysInMonth(period);
  return Array.from({ length: n }, (_, i) => `${y}-${String(m).padStart(2, '0')}-${String(i + 1).padStart(2, '0')}`);
}

/** 0 = Sunday ... 6 = Saturday */
export function weekday(date: string): number {
  const [y, m, d] = parts(date);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}
