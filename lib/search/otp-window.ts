/**
 * The `withinMinutes` query parameter of the one-time-code routes, shared by
 * `GET /api/v1/emailInbox/{id}/otp` and `GET /api/v1/phoneInbox/{id}/otp` so the
 * two channels cannot disagree on what a valid window is.
 */

import { OTP_DEFAULT_WINDOW_MINUTES } from '@/lib/services/email-inbox'

export const MIN_WINDOW_MINUTES = 1
export const MAX_WINDOW_MINUTES = 1440
const DECIMAL_INTEGER = /^\d+$/

/**
 * Strict on purpose, like decodeCursor/clampLimit: `Number()` coercion alone
 * accepts `"1e2"`, `" 12 "` and `"Infinity"`, all of which are attacker
 * inputs on a query string.
 */
export function parseWindowMinutes(raw: string | null): number | { error: string } {
  if (raw === null) return OTP_DEFAULT_WINDOW_MINUTES

  const invalid = {
    error: `withinMinutes must be an integer between ${MIN_WINDOW_MINUTES} and ${MAX_WINDOW_MINUTES}`,
  }
  if (!DECIMAL_INTEGER.test(raw)) return invalid

  const value = Number(raw)
  if (value < MIN_WINDOW_MINUTES || value > MAX_WINDOW_MINUTES) return invalid
  return value
}
