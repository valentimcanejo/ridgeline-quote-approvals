// Time helpers. `now` is always passed in; nothing here reads the system clock.

/** Calendar date (YYYY-MM-DD) of `instant` in the given IANA timezone. */
export function localDate(instant: Date, timeZone: string): string {
  // en-CA formats as YYYY-MM-DD.
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(instant);
}

export function hoursBetween(earlier: Date, later: Date): number {
  return (later.getTime() - earlier.getTime()) / 3_600_000;
}

/** Inclusive date-range check on YYYY-MM-DD strings (lexical order = chronological order). */
export function dateInRange(date: string, from: string, to: string): boolean {
  return from <= date && date <= to;
}
