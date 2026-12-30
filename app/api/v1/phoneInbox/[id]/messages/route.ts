import { withApiKey } from '@/lib/auth/with-auth'
import { toOrgScope } from '@/lib/services/scope'
import { listPhoneMessages } from '@/lib/services/phone-message'
import { serializePublicPhoneMessage } from '@/lib/serializers/public/phone-inbox'
import { decodeCursor, type DecodedCursor } from '@/lib/pagination/cursor'
import { clampLimit } from '@/lib/pagination/params'
import { SearchParamError, type MessageSearch } from '@/lib/search/message-search-params'
import { hasNul, isUuid, usableCursor } from '@/lib/sms/input-guards'
import { parsePhoneMessageSearch } from '@/lib/sms/search-params'
import { jsonSuccess, jsonError } from '@/lib/api-helpers'

/**
 * The same contract as `GET /api/v1/emailInbox/{id}/messages` for what a text
 * has: newest first, a `threadId` listing also newest first (email's is oldest
 * first; a text thread is one sender, so oldest-first would bury the latest
 * code), `grouped`, `q`, `from` and `categories` (no `tags`), one cursor.
 * Envelope keys match email's.
 */
export const GET = withApiKey<{ id: string }>(
  { scopes: ['sms_messages:read'] },
  async (request, principal, { params }) => {
    const { id } = await params
    const searchParams = request.nextUrl.searchParams

    const { scope, error } = toOrgScope(principal)
    if (error) return error

    if (!isUuid(id)) return jsonError('Not found', 404)

    const threadId = searchParams.get('threadId')
    if (threadId !== null && (threadId.length === 0 || hasNul(threadId))) {
      return jsonError('threadId is invalid', 400)
    }

    let cursor: DecodedCursor | null = null
    const cursorParam = searchParams.get('cursor')
    if (cursorParam) {
      try {
        cursor = decodeCursor(cursorParam)
      } catch {
        return jsonError('Invalid cursor', 400)
      }
      if (!usableCursor(cursor)) return jsonError('Invalid cursor', 400)
    }

    const grouped = searchParams.get('grouped') === 'true'

    let search: MessageSearch | null
    try {
      search = parsePhoneMessageSearch(searchParams, { grouped, threadId })
    } catch (err) {
      if (err instanceof SearchParamError) return jsonError(err.message, 400)
      throw err
    }

    const result = await listPhoneMessages(scope, id, {
      limit: clampLimit(searchParams.get('limit')),
      cursor,
      threadId,
      grouped,
      search,
    })

    if (!result) return jsonError('Not found', 404)

    return jsonSuccess({
      messages: result.messages.map(serializePublicPhoneMessage),
      nextCursor: result.nextCursor,
      hasMore: result.hasMore,
    })
  },
)
