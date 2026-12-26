import { describe, expect, it } from 'vitest'
import { SearchParamError } from '@/lib/search/message-search-params'
import { parsePhoneMessageSearch } from '../search-params'

const plain = { grouped: false, threadId: null }

function parse(query: string, options = plain) {
  return parsePhoneMessageSearch(new URLSearchParams(query), options)
}

describe('parsePhoneMessageSearch (#148)', () => {
  it('returns null when nothing filters, so the plain listing path is kept', () => {
    expect(parse('')).toBeNull()
    expect(parse('q=%20%20&from=')).toBeNull()
  })

  it('reads q, from and categories like the email parser', () => {
    expect(parse('q=code&from=32665&categories=Security,Finance')).toEqual({
      q: 'code',
      from: '32665',
      tags: [],
      categories: ['Security', 'Finance'],
    })
  })

  it('refuses tags, which a text message does not have', () => {
    // Quietly ignoring it would return every message for a caller who asked for
    // a subset.
    expect(() => parse('tags=billing')).toThrow(SearchParamError)
    expect(() => parse('tags=billing')).toThrow(/tags/)
  })

  it('keeps the shared caps and the grouped-mode conflict', () => {
    expect(() => parse(`q=${'x'.repeat(201)}`)).toThrow(SearchParamError)
    expect(() => parse('q=code', { grouped: true, threadId: null })).toThrow(/grouped/)
  })

  it.each(['q', 'from', 'categories'])('refuses a NUL byte in %s, which Postgres rejects in text', (name) => {
    expect(() => parse(`${name}=a%00b`)).toThrow(SearchParamError)
  })
})
