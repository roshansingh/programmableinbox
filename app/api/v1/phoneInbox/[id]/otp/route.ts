import { withApiKey } from '@/lib/auth/with-auth'
import { toOrgScope } from '@/lib/services/scope'
import { findLatestPhoneOtp } from '@/lib/services/phone-message'
import { serializePublicPhoneMessage } from '@/lib/serializers/public/phone-inbox'
import { SearchParamError, type MessageSearch } from '@/lib/search/message-search-params'
import { parseWindowMinutes } from '@/lib/search/otp-window'
import { parsePhoneMessageSearch } from '@/lib/sms/search-params'
import { jsonSuccess, jsonError } from '@/lib/api-helpers'

// A read of extracted message content, so it takes sms_messages:read rather than
// sms_inboxes:read, like the email route does with email_messages:read. Shares
// its lookup (findLatestPhoneOtp) and response shape (otp + the message it came
// from) with the MCP tool pibx_sms_get_latest_otp.
//
// `extractedOtp` is filled at ingest by the regex and, when that finds nothing,
// by LLM enrichment (#146), so a code can appear a moment after the text does.
export const GET = withApiKey<{ id: string }>(
  { scopes: ['sms_messages:read'] },
  async (request, principal, { params }) => {
    const { id } = await params
    const searchParams = request.nextUrl.searchParams

    const { scope, error } = toOrgScope(principal)
    if (error) return error

    const windowMinutes = parseWindowMinutes(searchParams.get('withinMinutes'))
    if (typeof windowMinutes !== 'number') return jsonError(windowMinutes.error, 400)

    // Only ever filters on `from`, mirroring the MCP tool and the email route.
    const fromParam = searchParams.get('from')
    let search: MessageSearch | null = null
    if (fromParam) {
      try {
        search = parsePhoneMessageSearch(new URLSearchParams({ from: fromParam }), {
          grouped: false,
          threadId: null,
        })
      } catch (err) {
        if (err instanceof SearchParamError) return jsonError(err.message, 400)
        throw err
      }
    }

    const result = await findLatestPhoneOtp(scope, id, { search, windowMinutes })
    if (!result) return jsonError('Not found', 404)

    if (!result.found) {
      // Distinguishes "nothing arrived" from "something arrived but is stale",
      // because the fix differs: wait and retry, versus request a new code.
      return jsonError(
        result.stale
          ? `A one-time code was found but it is older than ${windowMinutes} minutes. Request a new one, or raise withinMinutes if an older code is acceptable.`
          : `No message with a one-time code has arrived in the last ${windowMinutes} minutes.`,
        404,
      )
    }

    return jsonSuccess({
      otp: result.message.extractedOtp as string,
      message: serializePublicPhoneMessage(result.message),
    })
  },
)
