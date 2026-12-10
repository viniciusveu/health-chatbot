/**
 * Reads a non-negative number from configuration. Unset, blank or invalid
 * values fall back to the default: Number('') is 0, so a blank variable in
 * .env would otherwise silently disable retries or delays.
 */
export function parseNonNegativeNumber(
  value: unknown,
  fallback: number,
): number {
  if (value === undefined || value === null || String(value).trim() === '') {
    return fallback;
  }

  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}

/** The largest value of a Postgres `integer` column, such as appointment ids. */
export const MAX_INT32 = 2_147_483_647;

/**
 * A record id written as text: a positive integer in its plain form ("42",
 * not " 42", "042" or "4.2e1") that fits an `integer` column. A larger one
 * would pass a digits-only check and then fail at the database.
 */
export function isIdString(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^[1-9]\d{0,9}$/.test(value) &&
    Number(value) <= MAX_INT32
  );
}
