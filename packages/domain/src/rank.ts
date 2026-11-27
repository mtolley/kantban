/**
 * Fractional rank keys (ADR 0006): strings over an ordered alphabet that sort as plain text,
 * with a new key always available between any two.
 */
const DIGITS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";

/**
 * A key that sorts strictly between `before` and `after`. Null means "no neighbour on that side".
 * Keys never end in the smallest digit, which keeps a key available below any other.
 */
export function rankBetween(before: string | null, after: string | null): string {
  return midpoint(before ?? "", after);
}

function midpoint(a: string, b: string | null): string {
  if (b !== null) {
    // Shared prefix: recurse on what follows it.
    let n = 0;
    while ((a[n] ?? DIGITS[0]) === b[n]) n++;
    if (n > 0) return b.slice(0, n) + midpoint(a.slice(n), b.slice(n));
  }
  const digitA = a.length > 0 ? DIGITS.indexOf(a[0]!) : 0;
  const digitB = b !== null ? DIGITS.indexOf(b[0]!) : DIGITS.length;
  if (digitB - digitA > 1) return DIGITS[Math.round((digitA + digitB) / 2)]!;
  // Adjacent digits: keep a's first digit and find room after it.
  if (b !== null && b.length > 1) return b.slice(0, 1);
  return DIGITS[digitA]! + midpoint(a.slice(1), null);
}
