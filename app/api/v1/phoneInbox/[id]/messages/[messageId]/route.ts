import { withApiKey } from '@/lib/auth/with-auth'
import { toOrgScope } from '@/lib/services/scope'
import { getPhoneMessage } from '@/lib/services/phone-message'
import { serializePublicPhoneMessage } from '@/lib/serializers/public/phone-inbox'
import { jsonSuccess, jsonError } from '@/lib/api-helpers'

/** GET only. Read state is the dashboard's; nothing here mutates a text. */
export const GET = withApiKey<{ id: string; messageId: string }>(
  { scopes: ['sms_messages:read'] },
  async (_request, principal, { params }) => {
    const { id: inboxId, messageId } = await params

    const { scope, error } = toOrgScope(principal)
    if (error) return error

    // The service answers null for an id that is not a UUID, so a malformed id is
    // the same 404 as a missing one.
    const message = await getPhoneMessage(scope, inboxId, messageId)
    if (!message) return jsonError('Message not found', 404)

    return jsonSuccess(serializePublicPhoneMessage(message))
  },
)
