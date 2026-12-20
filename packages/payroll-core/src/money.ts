/**
 * Money is always an integer number of paise (1 rupee = 100 paise).
 * Ratios are rounded half-up exactly once, using BigInt so there is no
 * floating-point error.
 */
export type Paise = number;

/** round-half-up of num/den for num >= 0 and den > 0 */
export function roundDiv(num: bigint, den: bigint): bigint {
  if (den <= 0n) throw new Error('roundDiv: denominator must be positive');
  if (num < 0n) throw new Error('roundDiv: numerator must not be negative');
  return (2n * num + den) / (2n * den);
}

/** round(a * b / c) with integer inputs, half-up */
export function mulDivRound(a: number, b: number, c: number): Paise {
  assertInt(a, 'a');
  assertInt(b, 'b');
  assertInt(c, 'c');
  return Number(roundDiv(BigInt(a) * BigInt(b), BigInt(c)));
}

export function assertInt(n: number, label: string): void {
  if (!Number.isInteger(n)) throw new Error(`${label} must be an integer, got ${n}`);
}

/** "20000", "20,000.5", "₹1,333.33" -> paise (exact, no floats) */
export function rupeesToPaise(text: string): Paise {
  const cleaned = text.replace(/[₹,\s]/g, '');
  const m = /^(-)?(\d+)(?:\.(\d{1,2}))?$/.exec(cleaned);
  if (!m) throw new Error(`not a rupee amount: "${text}"`);
  const paise = Number(m[2]) * 100 + Number((m[3] ?? '').padEnd(2, '0') || '0');
  return m[1] ? -paise : paise;
}

/** paise -> "20000.00" */
export function paiseToRupees(p: Paise): string {
  assertInt(p, 'paise');
  const sign = p < 0 ? '-' : '';
  const abs = Math.abs(p);
  return `${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, '0')}`;
}

/** decimal number with at most 2 places -> integer hundredths (e.g. 2.5 -> 250) */
export function toHundredths(x: number): number {
  return Math.round(x * 100);
}
