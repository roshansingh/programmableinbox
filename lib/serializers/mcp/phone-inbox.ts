import { MAX_DETAIL_BODY_LENGTH, SNIPPET_LENGTH, truncate } from './email-inbox'

/**
 * The MCP contract for phone inboxes and texts (#148), sharing the email
 * serializers' budget rules: a list row is a snippet, the full body is a
 * per-message call, and a cut is always marked so a model cannot mistake a
 * truncated body for a complete one.
 *
 * A text is capped at 4000 characters at ingest, so the detailed body rarely
 * truncates; the cap stays so a change to that limit cannot blow a tool result.
 * Media is never stored, so there is nothing to withhold except the count, and
 * link metadata is worker output that the public contract omits too.
 */

type PhoneInboxRow = {
  id: string
  phoneNumber: string
  countryCode: string
  status: 'pending' | 'active' | 'released' | 'failed'
  createdAt: Date
}

type PhoneMessageRow = {
  id: string
  threadId: string
  from: string
  to: string
  body: string
  mediaCount: number
  isRead: boolean
  categories: string[]
  extractedOtp: string | null
  createdAt: Date
  /** Present only on rows from the grouped thread-list query. */
  threadCount?: number
}

export function serializeMcpPhoneInbox(inbox: PhoneInboxRow) {
  return {
    id: inbox.id,
    phoneNumber: inbox.phoneNumber,
    countryCode: inbox.countryCode,
    // Worth a model's attention: a `pending` number discards its texts.
    status: inbox.status,
    createdAt: inbox.createdAt.toISOString(),
  }
}

/**
 * A list row. `extractedOtp` is here on purpose: the point of
 * `pibx_sms_get_latest_otp` is that a code is findable in one call, and a model
 * scanning a list should not have to open each text to notice one.
 */
export function serializeMcpPhoneMessageConcise(message: PhoneMessageRow) {
  return {
    id: message.id,
    threadId: message.threadId,
    from: message.from,
    to: message.to,
    createdAt: message.createdAt.toISOString(),
    isRead: message.isRead,
    mediaCount: message.mediaCount,
    categories: message.categories,
    extractedOtp: message.extractedOtp,
    snippet: truncate(message.body, SNIPPET_LENGTH, 'call pibx_sms_get_message for the full body'),
    /** Whether `snippet` is the whole body, so a model can tell if opening the text could add anything. */
    hasMoreBody: message.body.length > SNIPPET_LENGTH,
    ...(message.threadCount !== undefined && { threadCount: message.threadCount }),
  }
}

/** A single-text read: the concise row with the body in place of the snippet, still bounded. */
export function serializeMcpPhoneMessageDetailed(message: PhoneMessageRow) {
  const { snippet: _snippet, hasMoreBody: _hasMoreBody, ...concise } = serializeMcpPhoneMessageConcise(message)

  return {
    ...concise,
    body: truncate(message.body, MAX_DETAIL_BODY_LENGTH),
  }
}
