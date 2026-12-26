import {
  parseMessageSearch,
  SearchParamError,
  type MessageSearch,
  type ParseMessageSearchOptions,
} from '@/lib/search/message-search-params'
import { hasNul } from './input-guards'

/**
 * Search parameters for phone messages (#148): the email parser's caps and its
 * grouped-mode rule, narrowed to what a text actually has.
 *
 * A text has no tags, so `tags` is refused rather than ignored: an ignored
 * filter returns every message to a caller who asked for a subset, with a 200.
 * NUL is refused because the values reach Postgres as text parameters, which
 * reject U+0000 and would turn a bad request into a 500.
 *
 * @throws {SearchParamError} on anything the shared parser rejects, plus the two above.
 */
export function parsePhoneMessageSearch(
  searchParams: URLSearchParams,
  options: ParseMessageSearchOptions,
): MessageSearch | null {
  const search = parseMessageSearch(searchParams, options)
  if (search === null) return null

  if (search.tags.length > 0) {
    throw new SearchParamError('tags is not supported for SMS messages')
  }

  const values = [search.q, search.from, ...search.categories]
  if (values.some((value) => value !== null && hasNul(value))) {
    throw new SearchParamError('search values must not contain NUL characters')
  }

  return search
}
