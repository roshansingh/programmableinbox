import { withApiKey } from '@/lib/auth/with-auth'
import { toOrgScope } from '@/lib/services/scope'
import { getPhoneInbox } from '@/lib/services/phone-inbox'
import { serializePublicPhoneInbox } from '@/lib/serializers/public/phone-inbox'
import { isUuid } from '@/lib/sms/input-guards'
import { jsonSuccess, jsonError } from '@/lib/api-helpers'

export const GET = withApiKey<{ id: string }>(
  { scopes: ['sms_inboxes:read'] },
  async (_request, principal, { params }) => {
    const { id } = await params

    const { scope, error } = toOrgScope(principal)
    if (error) return error

    // Not a UUID can match nothing; saying so beats letting Postgres throw on the cast.
    if (!isUuid(id)) return jsonError('Not found', 404)

    const inbox = await getPhoneInbox(scope, id)
    if (!inbox) return jsonError('Not found', 404)

    return jsonSuccess(serializePublicPhoneInbox(inbox))
  },
)
