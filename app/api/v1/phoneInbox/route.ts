import { withApiKey } from '@/lib/auth/with-auth'
import { toOrgScope } from '@/lib/services/scope'
import { listPhoneInboxes } from '@/lib/services/phone-inbox'
import { serializePublicPhoneInbox } from '@/lib/serializers/public/phone-inbox'
import { jsonSuccess } from '@/lib/api-helpers'

/**
 * Read-only on purpose (#148): a number is bought from Twilio, a recurring
 * charge, so provisioning and releasing stay dashboard actions behind a user
 * session. No organizationId filter either: a key is bound to one organization.
 */
export const GET = withApiKey({ scopes: ['sms_inboxes:read'] }, async (_request, principal) => {
  const { scope, error } = toOrgScope(principal)
  if (error) return error

  const inboxes = await listPhoneInboxes(scope)
  return jsonSuccess(inboxes.map(serializePublicPhoneInbox))
})
