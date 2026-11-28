const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** A length of time in its two largest sensible units: "3d 4h", "5h 10m", "12m", "under a minute". */
export function duration(ms: number): string {
  if (ms < MINUTE) return "under a minute";
  const [days, hours, minutes] = [Math.floor(ms / DAY), Math.floor((ms % DAY) / HOUR), Math.floor((ms % HOUR) / MINUTE)];
  if (days > 0) return hours > 0 && days < 10 ? `${days}d ${hours}h` : `${days}d`;
  if (hours > 0) return minutes > 0 ? `${hours}h ${minutes}m` : `${hours}h`;
  return `${minutes}m`;
}

/** The middle value, or null of nothing. */
export function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
}

export const dateTime = (iso: string): string =>
  new Date(iso).toLocaleString(undefined, { year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
export const date = (iso: string): string => new Date(iso).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });

/**
 * Where a dragged Work Item would land among the cards of a Column: the identity of the card it would sit
 * before, or null for the bottom. `midpoints` are the vertical centres of the other cards, top to bottom.
 */
export function dropBefore(pointerY: number, cards: { id: string; middle: number }[]): string | null {
  return cards.find((c) => pointerY < c.middle)?.id ?? null;
}
