import type { DecodedCursor } from '@/lib/pagination/cursor'

/**
 * Shape checks for caller-supplied ids and cursors on the phone-message surfaces
 * (dashboard route, `/api/v1/phoneInbox`, the `pibx_sms_*` MCP tools).
 *
 * `PhoneMessage` and `PhoneInbox` ids are `@db.Uuid`, and the keyset queries cast
 * with `::uuid`. A value that is not a UUID does not match nothing, it makes
 * Postgres throw, which surfaces as a 500 for what is only a bad request. Every
 * entry point checks here first so there is one definition of "usable".
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function isUuid(value: string): boolean {
  return UUID.test(value)
}

/** Postgres stores years 4713 BC to 294276 AD; anything a real message could carry is far inside this. */
const MAX_CURSOR_EPOCH_MS = 253_402_300_799_999 // 9999-12-31

/**
 * `decodeCursor` checks the shape, not whether Postgres can use it: a non-UUID
 * id fails the `::uuid` cast and an instant outside timestamptz's range fails the
 * comparison, both as unhandled exceptions.
 */
export function usableCursor(cursor: DecodedCursor): boolean {
  return isUuid(cursor.id) && cursor.epochMs >= 0 && cursor.epochMs <= MAX_CURSOR_EPOCH_MS
}

/** Postgres rejects U+0000 in text, which would be a 500 for what is only a bad request. */
export function hasNul(value: string): boolean {
  return value.includes('\u0000')
}
