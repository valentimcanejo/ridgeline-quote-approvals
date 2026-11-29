// Money is handled in integer cents to avoid float drift; converted to dollars only for output.

export function toCents(dollars: number): number {
  return Math.round(dollars * 100);
}

export function fromCents(cents: number): number {
  return cents / 100;
}

/** Round to 2 decimals for output (e.g. effective_discount_pct). */
export function round2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}
