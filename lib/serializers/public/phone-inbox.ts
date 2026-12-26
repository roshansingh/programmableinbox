/**
 * The external API contract for phone inboxes and their texts (#148). Hand-written
 * allowlists, like `email-inbox.ts` beside it: never a model spread, so a column
 * added to the schema cannot publish itself. The inline snapshots in the tests are
 * the enforcement.
 *
 * Deliberately left out, and why:
 * - `userId`: identifies another member of the organization.
 * - `providerId` and `externalId`: Twilio's identifiers, internal to the integration.
 * - `capabilities`: an unversioned provider blob with no consumer yet. Adding a
 *   field later is compatible; removing one is not.
 * - `metadata`: link extraction output, worker state like email's, which the email
 *   contract does not publish either.
 * - `enrichedAt`, `deletedAt`, `organizationId` on messages: worker and tenancy
 *   internals.
 */
type PhoneInboxRow = {
  id: string
  organizationId: string
  phoneNumber: string
  countryCode: string
  status: 'pending' | 'active' | 'released' | 'failed'
  createdAt: Date
  updatedAt: Date
}

type PhoneMessageRow = {
  id: string
  phoneInboxId: string
  from: string
  to: string
  body: string
  mediaCount: number
  threadId: string
  extractedOtp: string | null
  categories: string[]
  isRead: boolean
  createdAt: Date
  /** Present only on rows from the grouped thread-list query. */
  threadCount?: number
}

export function serializePublicPhoneInbox(inbox: PhoneInboxRow) {
  return {
    id: inbox.id,
    organizationId: inbox.organizationId,
    phoneNumber: inbox.phoneNumber,
    countryCode: inbox.countryCode,
    // A `pending` number discards its texts (the webhook answers 200 and drops
    // them), so a client has to be able to tell it from an `active` one.
    status: inbox.status,
    createdAt: inbox.createdAt.toISOString(),
    updatedAt: inbox.updatedAt.toISOString(),
  }
}

export function serializePublicPhoneMessage(message: PhoneMessageRow) {
  return {
    id: message.id,
    phoneInboxId: message.phoneInboxId,
    threadId: message.threadId,
    from: message.from,
    to: message.to,
    body: message.body,
    // Media is never stored, only how many attachments were dropped.
    mediaCount: message.mediaCount,
    isRead: message.isRead,
    categories: message.categories,
    extractedOtp: message.extractedOtp,
    createdAt: message.createdAt.toISOString(),
    // Omitted rather than undefined when absent, so a flat listing carries no key
    // only the grouped view populates.
    ...(message.threadCount !== undefined && { threadCount: message.threadCount }),
  }
}
