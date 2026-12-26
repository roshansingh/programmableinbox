import 'server-only'
import { Prisma } from '@/lib/generated/prisma/client'
import { prisma } from '@/lib/db'
import { encodeCursor, type DecodedCursor } from '@/lib/pagination/cursor'
import type { MessageSearch } from '@/lib/search/message-search-params'
import { isUuid } from '@/lib/sms/input-guards'
import { OTP_DEFAULT_WINDOW_MINUTES, OTP_SCAN_LIMIT } from './email-inbox'
import { escapeLikePattern } from './message-search'
import { getPhoneInbox } from './phone-inbox'
import type { MessageReadScope, OrgScope } from './scope'

/**
 * Reads and read-state for `PhoneMessage` (issue #143).
 *
 * `PhoneMessage` is not in `SOFT_DELETE_MODELS`, so the soft-delete client
 * extension does not filter it: every query here writes `deletedAt` by hand, the
 * raw one included. Dropping it from one of them would serve a deleted message.
 *
 * Every function resolves the inbox through the caller's scope first, so an inbox
 * outside it is indistinguishable from one that does not exist. The inbox must
 * also be live (`pending`/`active`): a released number's messages are not browsable.
 */

export type PhoneMessageRow = {
  id: string
  phoneInboxId: string
  from: string
  to: string
  body: string
  mediaCount: number
  threadId: string
  extractedOtp: string | null
  categories: string[]
  metadata: unknown
  isRead: boolean
  createdAt: Date
}

/** The latest message of a thread, plus how many live messages and unread ones it holds. */
export type PhoneThreadHead = PhoneMessageRow & { threadCount: number; unreadCount: number }

type Page<T> = { rows: T[]; nextCursor: string | null; hasMore: boolean }

function page<T extends { createdAt: Date; id: string }>(rows: T[], limit: number): Page<T> {
  const hasMore = rows.length > limit
  const kept = hasMore ? rows.slice(0, limit) : rows
  return { rows: kept, hasMore, nextCursor: hasMore ? encodeCursor(kept[kept.length - 1]) : null }
}

/**
 * One row per counterparty, newest thread first, keyset-paginated by
 * (createdAt, id). Raw SQL because Prisma cannot express `DISTINCT ON`. Both
 * counts are window functions over the whole partition, evaluated before
 * `DISTINCT ON` collapses it, so they cover every live message in the thread.
 * Cursor comparison is in epoch milliseconds to stay timezone-independent, and
 * the `::uuid` casts are required because bound params arrive as text.
 */
export async function listPhoneThreads(
  scope: OrgScope,
  inboxId: string,
  opts: { limit: number; cursor: DecodedCursor | null },
): Promise<Page<PhoneThreadHead> | null> {
  if (!(await getPhoneInbox(scope, inboxId))) return null
  return fetchThreadHeads(inboxId, opts)
}

/** The query behind `listPhoneThreads`, for a caller that has already resolved the inbox. */
async function fetchThreadHeads(
  inboxId: string,
  opts: { limit: number; cursor: DecodedCursor | null },
): Promise<Page<PhoneThreadHead>> {
  const cursorFilter = opts.cursor
    ? Prisma.sql`WHERE ((extract(epoch from "createdAt") * 1000)::bigint, "id") < (${opts.cursor.epochMs}::bigint, ${opts.cursor.id}::uuid)`
    : Prisma.empty

  const rows = await prisma.$queryRaw<PhoneThreadHead[]>`
    WITH heads AS (
      SELECT DISTINCT ON ("threadId")
             "id", "phoneInboxId", "from", "to", "body", "mediaCount", "threadId",
             "extractedOtp", "categories", "metadata", "isRead", "createdAt",
             (count(*) OVER (PARTITION BY "threadId"))::int AS "threadCount",
             (count(*) FILTER (WHERE NOT "isRead") OVER (PARTITION BY "threadId"))::int AS "unreadCount"
      FROM phone_messages
      WHERE "phoneInboxId" = ${inboxId}::uuid
        AND "deletedAt" IS NULL
      ORDER BY "threadId", "createdAt" DESC, "id" DESC
    )
    SELECT * FROM heads
    ${cursorFilter}
    ORDER BY "createdAt" DESC, "id" DESC
    LIMIT ${opts.limit + 1}
  `
  return page(rows, opts.limit)
}

const MESSAGE_SELECT = {
  id: true,
  phoneInboxId: true,
  from: true,
  to: true,
  body: true,
  mediaCount: true,
  threadId: true,
  extractedOtp: true,
  categories: true,
  metadata: true,
  isRead: true,
  createdAt: true,
} as const

/**
 * One thread's messages, newest first. The newest message is the one that matters
 * for a one-time-code inbox, so the first page must hold it however long the
 * thread is; the client reverses a page for display and pages backwards for older
 * ones. The cursor comparison has to match that direction or pagination skips or
 * repeats rows. `phoneInboxId` is bound as well as `threadId`, so a thread id
 * belonging to another inbox returns nothing even though it is only a string.
 */
export async function listThreadMessages(
  scope: OrgScope,
  inboxId: string,
  threadId: string,
  opts: { limit: number; cursor: DecodedCursor | null },
): Promise<Page<PhoneMessageRow> | null> {
  if (!(await getPhoneInbox(scope, inboxId))) return null

  const where: Prisma.PhoneMessageWhereInput = { phoneInboxId: inboxId, threadId, deletedAt: null }
  if (opts.cursor) {
    where.OR = [
      { createdAt: { lt: opts.cursor.createdAt } },
      { createdAt: opts.cursor.createdAt, id: { lt: opts.cursor.id } },
    ]
  }

  const rows = await prisma.phoneMessage.findMany({
    where,
    select: MESSAGE_SELECT,
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: opts.limit + 1,
  })
  return page(rows, opts.limit)
}

/**
 * Sets read state for every live message in one thread. Organization-wide, like
 * email (issue #138): any member who can see the inbox may do it, which is why
 * it takes `MessageReadScope` rather than the creator-only `OwnerScope`.
 * Returns how many rows changed, or `null` for an inbox outside the scope.
 */
export async function markThreadRead(
  scope: MessageReadScope,
  inboxId: string,
  threadId: string,
  isRead: boolean,
): Promise<{ updated: number } | null> {
  if (!(await getPhoneInbox(scope, inboxId))) return null

  const { count } = await prisma.phoneMessage.updateMany({
    where: { phoneInboxId: inboxId, threadId, deletedAt: null, isRead: !isRead },
    data: { isRead },
  })
  return { updated: count }
}

// ---------------------------------------------------------------------------
// External reads (#148): GET /api/v1/phoneInbox and the pibx_sms_* MCP tools.
//
// Same contract as the email equivalents in `email-inbox.ts` so a client written
// for one works for the other: one cursor, an inbox listing newest first, a
// thread listing oldest first (the dashboard route above pages a thread newest
// first because its UI loads older messages on demand; this surface does not).
// ---------------------------------------------------------------------------

export type ListPhoneMessagesOptions = {
  limit: number
  cursor: DecodedCursor | null
  threadId?: string | null
  grouped?: boolean
  /**
   * Filters, or null for a plain listing. `tags` is ignored (a text has none);
   * `parsePhoneMessageSearch` refuses it before it gets here.
   */
  search?: MessageSearch | null
}

/** A plain message, or a thread's latest message with its counts (grouped mode). */
export type PhoneMessageListRow = PhoneMessageRow | PhoneThreadHead

export type ListPhoneMessagesResult = {
  messages: PhoneMessageListRow[]
  nextCursor: string | null
  hasMore: boolean
}

/**
 * Lists messages in one inbox, or null when the inbox is not visible to `scope`
 * (another organization's, released, missing, or an id that is not a UUID, which
 * all look the same from outside).
 *
 * `q` and `from` are case-insensitive substrings matched literally: a search for
 * `50%` means those three characters, not a pattern. `q` is a
 * substring match, not full text, because a phone message has no search vector;
 * the scan stays inside one inbox's `(phoneInboxId, createdAt)` index range.
 */
export async function listPhoneMessages(
  scope: OrgScope,
  inboxId: string,
  opts: ListPhoneMessagesOptions,
): Promise<ListPhoneMessagesResult | null> {
  if (!isUuid(inboxId)) return null
  if (!(await getPhoneInbox(scope, inboxId))) return null

  // Same precedence as email: a thread filter or a search overrides grouping (the
  // route has already refused grouped + search).
  if (opts.grouped && !opts.threadId && !opts.search) {
    const result = await fetchThreadHeads(inboxId, { limit: opts.limit, cursor: opts.cursor })
    return { messages: result.rows, nextCursor: result.nextCursor, hasMore: result.hasMore }
  }

  // A thread reads top to bottom, an inbox newest first. The cursor comparison
  // must flip with the order or pagination skips or repeats rows.
  const asc = Boolean(opts.threadId)

  const where: Prisma.PhoneMessageWhereInput = { phoneInboxId: inboxId, deletedAt: null }
  if (opts.threadId) where.threadId = opts.threadId

  const filters: Prisma.PhoneMessageWhereInput[] = []
  // Escaped by hand: Prisma's `contains` passes `%` and `_` through as LIKE
  // wildcards (verified against this adapter), so `from=%` would match everything
  // while looking like a filter. See `escapeLikePattern`.
  if (opts.search?.q) {
    filters.push({ body: { contains: escapeLikePattern(opts.search.q), mode: 'insensitive' } })
  }
  if (opts.search?.from) {
    filters.push({ from: { contains: escapeLikePattern(opts.search.from), mode: 'insensitive' } })
  }
  if (opts.search && opts.search.categories.length > 0) {
    filters.push({ categories: { hasSome: opts.search.categories } })
  }
  if (filters.length > 0) where.AND = filters

  if (opts.cursor) {
    where.OR = asc
      ? [
          { createdAt: { gt: opts.cursor.createdAt } },
          { createdAt: opts.cursor.createdAt, id: { gt: opts.cursor.id } },
        ]
      : [
          { createdAt: { lt: opts.cursor.createdAt } },
          { createdAt: opts.cursor.createdAt, id: { lt: opts.cursor.id } },
        ]
  }

  const rows = await prisma.phoneMessage.findMany({
    where,
    select: MESSAGE_SELECT,
    orderBy: [{ createdAt: asc ? 'asc' : 'desc' }, { id: asc ? 'asc' : 'desc' }],
    take: opts.limit + 1,
  })
  const result = page(rows, opts.limit)
  return { messages: result.rows, nextCursor: result.nextCursor, hasMore: result.hasMore }
}

/**
 * One message, or null when the inbox is not visible, the id is not in *that*
 * inbox, it was deleted, or either id is not a UUID. The inbox id is part of the
 * query, so a message id from another inbox is not found through this one.
 */
export async function getPhoneMessage(
  scope: OrgScope,
  inboxId: string,
  messageId: string,
): Promise<PhoneMessageRow | null> {
  if (!isUuid(inboxId) || !isUuid(messageId)) return null
  if (!(await getPhoneInbox(scope, inboxId))) return null

  return prisma.phoneMessage.findFirst({
    where: { id: messageId, phoneInboxId: inboxId, deletedAt: null },
    select: MESSAGE_SELECT,
  })
}

export type LatestPhoneOtpResult =
  | { found: true; message: PhoneMessageRow }
  // A code that arrived but is older than the window is a different answer from
  // nothing arriving: the fix is to request a new code, not to wait.
  | { found: false; stale: boolean }

/**
 * The shared core of "read the code back for this number", used by both the v1
 * route and `pibx_sms_get_latest_otp` so the scan depth, freshness window and
 * stale-versus-none distinction live in one place. Mirrors `findLatestOtp` in
 * `email-inbox.ts`. Returns null when the inbox is not visible, so a caller can
 * tell that from "no code yet".
 */
export async function findLatestPhoneOtp(
  scope: OrgScope,
  inboxId: string,
  opts: { search?: MessageSearch | null; windowMinutes?: number } = {},
): Promise<LatestPhoneOtpResult | null> {
  const result = await listPhoneMessages(scope, inboxId, {
    limit: OTP_SCAN_LIMIT,
    cursor: null,
    threadId: null,
    grouped: false,
    search: opts.search ?? null,
  })
  if (!result) return null

  const windowMinutes = opts.windowMinutes ?? OTP_DEFAULT_WINDOW_MINUTES
  const cutoff = Date.now() - windowMinutes * 60_000
  const rows = result.messages as PhoneMessageRow[]
  const match = rows.find((row) => row.extractedOtp !== null && row.createdAt.getTime() >= cutoff)

  if (!match) return { found: false, stale: rows.some((row) => row.extractedOtp !== null) }
  return { found: true, message: match }
}
