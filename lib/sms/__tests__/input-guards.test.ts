import { describe, expect, it } from 'vitest'
import { hasNul, isUuid, usableCursor } from '../input-guards'

describe('SMS input guards (#148)', () => {
  describe('isUuid', () => {
    it('accepts a UUID in either case', () => {
      expect(isUuid('0197b8e0-6c1a-7a3e-8f10-2b4c5d6e7f80')).toBe(true)
      expect(isUuid('0197B8E0-6C1A-7A3E-8F10-2B4C5D6E7F80')).toBe(true)
    })

    it.each(['', 'abc', '0197b8e0-6c1a-7a3e-8f10-2b4c5d6e7f8', '0197b8e0-6c1a-7a3e-8f10-2b4c5d6e7f80x', '../etc'])(
      'rejects %j, which Postgres would refuse to cast',
      (value) => {
        expect(isUuid(value)).toBe(false)
      },
    )
  })

  describe('usableCursor', () => {
    const id = '0197b8e0-6c1a-7a3e-8f10-2b4c5d6e7f80'

    it('accepts a cursor Postgres can compare against', () => {
      expect(usableCursor({ id, epochMs: 1_760_000_000_000 } as never)).toBe(true)
    })

    it('rejects a non-UUID id, which fails the ::uuid cast', () => {
      expect(usableCursor({ id: 'nope', epochMs: 1_760_000_000_000 } as never)).toBe(false)
    })

    it('rejects an instant outside timestamptz range', () => {
      expect(usableCursor({ id, epochMs: -1 } as never)).toBe(false)
      expect(usableCursor({ id, epochMs: 253_402_300_800_000 } as never)).toBe(false)
    })
  })

  describe('hasNul', () => {
    it('detects U+0000, which Postgres rejects in text', () => {
      expect(hasNul('a\u0000b')).toBe(true)
      expect(hasNul('ab')).toBe(false)
    })
  })
})
