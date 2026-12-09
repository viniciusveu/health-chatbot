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
