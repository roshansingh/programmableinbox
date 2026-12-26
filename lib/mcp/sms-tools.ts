import 'server-only'
import { fromJsonSchema } from '@modelcontextprotocol/server'
import type { McpServer } from '@modelcontextprotocol/server'
import { resolveScope } from '@/lib/api-key-scopes'
import type { ApiKeyPrincipal } from '@/lib/auth/principals'
import { OTP_DEFAULT_WINDOW_MINUTES } from '@/lib/services/email-inbox'
import { listPhoneInboxes } from '@/lib/services/phone-inbox'
import { findLatestPhoneOtp, getPhoneMessage, listPhoneMessages } from '@/lib/services/phone-message'
import { clampLimit } from '@/lib/pagination/params'
import type { DecodedCursor } from '@/lib/pagination/cursor'
import { MAX_FILTER_VALUES, MAX_QUERY_LENGTH, SearchParamError, type MessageSearch } from '@/lib/search/message-search-params'
import {
  serializeMcpPhoneInbox,
  serializeMcpPhoneMessageConcise,
  serializeMcpPhoneMessageDetailed,
} from '@/lib/serializers/mcp/phone-inbox'
import { hasNul, usableCursor } from '@/lib/sms/input-guards'
import { parsePhoneMessageSearch } from '@/lib/sms/search-params'
import { toolResult } from './tool-result'
import {
  authorize,
  CURSOR,
  decodeCursorArg,
  formatOf,
  LIMIT,
  READ_ONLY,
  registerTools,
  RESPONSE_FORMAT,
  run,
  ToolInputError,
  type ResponseFormat,
  type ToolDefinition,
} from './tools'

/**
 * The MCP tool surface over the read-only phone inbox API (#148): the SMS
 * counterpart of `EMAIL_TOOLS`, six tools named `pibx_sms_*`.
 *
 * Same posture as the email tools and for the same reasons (see `tools.ts`):
 * handlers call the service layer in process with an `OrgScope`, never our own
 * REST API with the caller's key; the schemas are plain JSON Schema through
 * `fromJsonSchema`; "the caller can fix this" is an `isError` result, not a
 * JSON-RPC error.
 *
 * Stricter than email in one respect: **there is no write tool at all**, not even
 * create or update. The epic is receive-only, and a number costs real money to
 * provision, so a model reading an attacker-controlled text must have nothing to
 * call that spends it. That is a property of this list, pinned by a test, and of
 * the types: no phone service here takes anything but an `OrgScope`.
 */

type Serializable = Parameters<typeof serializeMcpPhoneMessageConcise>[0]

function serializeRows(rows: unknown[], format: ResponseFormat) {
  return rows.map((row) =>
    format === 'detailed'
      ? serializeMcpPhoneMessageDetailed(row as Serializable)
      : serializeMcpPhoneMessageConcise(row as Serializable),
  )
}

const INBOX_ID = {
  type: 'string',
  description: 'The inbox id, as returned by pibx_sms_list_inboxes.',
} as const

type CommonListArgs = {
  inboxId: string
  limit?: number
  cursor?: string
  response_format?: ResponseFormat
}

/** The email helper's cursor check plus the one Postgres needs: a UUID id and an in-range instant. */
function cursorArg(cursor: string | undefined): DecodedCursor | null {
  const decoded = decodeCursorArg(cursor)
  if (decoded && !usableCursor(decoded)) {
    throw new ToolInputError(
      'The cursor is not valid. Use the nextCursor value from the previous call verbatim, or omit it to start from the first page.',
    )
  }
  return decoded
}

/** A thread id is free text, but Postgres rejects a NUL byte in it. */
function threadIdArg(threadId: string | undefined): string | null {
  if (threadId === undefined) return null
  if (threadId.length === 0 || hasNul(threadId)) {
    throw new ToolInputError('The threadId is not valid. Use the threadId of a message returned by this server.')
  }
  return threadId
}

/**
 * The search filter, through the same parser the REST route uses, so caps and the
 * NUL and tags rules live in one place. Typed arguments are rendered back into a
 * query string for the same reason `buildSearch` does it for email.
 */
function buildSearch(args: { q?: string; from?: string; categories?: string[]; threadId?: string }): MessageSearch {
  const params = new URLSearchParams()
  if (args.q) params.set('q', args.q)
  if (args.from) params.set('from', args.from)
  for (const category of args.categories ?? []) params.append('categories', category)

  let search: MessageSearch | null
  try {
    search = parsePhoneMessageSearch(params, { grouped: false, threadId: args.threadId ?? null })
  } catch (error) {
    if (error instanceof SearchParamError) throw new ToolInputError(error.message)
    throw error
  }

  if (search === null) {
    throw new ToolInputError(
      'Provide at least one of q, from or categories. To list messages without filtering, use pibx_sms_list_messages.',
    )
  }
  return search
}

function inboxNotFound(inboxId: string): ToolInputError {
  // Identical whether the inbox does not exist, belongs to another organization or
  // has been released.
  return new ToolInputError(
    `No inbox with id "${inboxId}" is available to this API key. Check the id: pibx_sms_list_inboxes lists the phone numbers a key can read, if this key holds sms_inboxes:read.`,
  )
}

const listInboxesTool: ToolDefinition = {
  name: 'pibx_sms_list_inboxes',
  scope: 'sms_inboxes:read',
  config: {
    title: 'List phone inboxes',
    description:
      'Lists the phone numbers this API key can read texts from. Start here: every other SMS tool takes an inboxId from this list. A number with status "pending" is not receiving.',
    inputSchema: fromJsonSchema<Record<string, never>>({
      type: 'object',
      properties: {},
      additionalProperties: false,
    }),
    annotations: READ_ONLY,
  },
  run: async (_args: never, principal) =>
    run(async () => {
      const scope = authorize(principal, 'sms_inboxes:read')
      const inboxes = await listPhoneInboxes(scope)
      return toolResult({ inboxes: inboxes.map(serializeMcpPhoneInbox) })
    }),
}

type ListMessagesArgs = CommonListArgs & { threadId?: string; grouped?: boolean }

const listMessagesTool: ToolDefinition = {
  name: 'pibx_sms_list_messages',
  scope: 'sms_messages:read',
  config: {
    title: 'List texts in a phone inbox',
    description:
      'Lists texts received by a phone number, newest first. Returns a snippet per text, not the full body — use pibx_sms_get_message for that. To find specific texts, prefer pibx_sms_search_messages. For a sign-in code use pibx_sms_get_latest_otp.',
    inputSchema: fromJsonSchema<ListMessagesArgs>({
      type: 'object',
      properties: {
        inboxId: INBOX_ID,
        threadId: {
          type: 'string',
          description:
            'Restrict to one thread (one counterparty, such as a short code). Texts are newest first, a thread included.',
        },
        grouped: {
          type: 'boolean',
          description:
            'Collapse to one row per thread (the latest text in each), with threadCount. Ignored when threadId is set.',
        },
        limit: LIMIT,
        cursor: CURSOR,
        response_format: RESPONSE_FORMAT,
      },
      required: ['inboxId'],
      additionalProperties: false,
    }),
    annotations: READ_ONLY,
  },
  run: async (args: never, principal) =>
    run(async () => {
      const typed = args as ListMessagesArgs
      const scope = authorize(principal, 'sms_messages:read')

      const result = await listPhoneMessages(scope, typed.inboxId, {
        limit: clampLimit(typed.limit),
        cursor: cursorArg(typed.cursor),
        threadId: threadIdArg(typed.threadId),
        grouped: typed.grouped ?? false,
        search: null,
      })
      if (!result) throw inboxNotFound(typed.inboxId)

      return toolResult({
        messages: serializeRows(result.messages, formatOf(typed)),
        nextCursor: result.nextCursor,
        hasMore: result.hasMore,
      })
    }),
}

type SearchMessagesArgs = CommonListArgs & {
  q?: string
  from?: string
  categories?: string[]
  threadId?: string
}

const searchMessagesTool: ToolDefinition = {
  name: 'pibx_sms_search_messages',
  scope: 'sms_messages:read',
  config: {
    title: 'Search texts in a phone inbox',
    description: [
      'Searches one phone number and returns matching texts, newest first.',
      'Filters combine with AND; multiple categories OR together.',
      'Filtering only — no relevance ranking — and results use the same cursor as pibx_sms_list_messages.',
      'q is a case-insensitive substring of the text body, not a full-text query, so quotes, "or" and "-" have no special meaning;',
      'from is a case-insensitive substring of the sender (a short code such as 32665, or a name such as GOOGLE);',
      'categories are exact matches and are only assigned once a text has been enriched, so a very recent text may have none.',
      'Texts have no tags.',
    ].join(' '),
    inputSchema: fromJsonSchema<SearchMessagesArgs>({
      type: 'object',
      properties: {
        inboxId: INBOX_ID,
        q: {
          type: 'string',
          maxLength: MAX_QUERY_LENGTH,
          description: 'Case-insensitive substring of the text body.',
        },
        from: {
          type: 'string',
          maxLength: MAX_QUERY_LENGTH,
          description: 'Case-insensitive substring of the sender, e.g. "32665" or "google".',
        },
        categories: {
          type: 'array',
          items: { type: 'string', maxLength: MAX_QUERY_LENGTH },
          maxItems: MAX_FILTER_VALUES,
          description: 'Exact category values. A text matching any of them matches.',
        },
        threadId: { type: 'string', description: 'Restrict the search to one thread.' },
        limit: LIMIT,
        cursor: CURSOR,
        response_format: RESPONSE_FORMAT,
      },
      required: ['inboxId'],
      additionalProperties: false,
    }),
    annotations: READ_ONLY,
  },
  run: async (args: never, principal) =>
    run(async () => {
      const typed = args as SearchMessagesArgs
      const scope = authorize(principal, 'sms_messages:read')
      const threadId = threadIdArg(typed.threadId)
      const search = buildSearch({ ...typed, threadId: threadId ?? undefined })

      const result = await listPhoneMessages(scope, typed.inboxId, {
        limit: clampLimit(typed.limit),
        cursor: cursorArg(typed.cursor),
        threadId,
        // Never grouped: there is no such argument, so the combination the parser
        // rejects cannot be asked for.
        grouped: false,
        search,
      })
      if (!result) throw inboxNotFound(typed.inboxId)

      return toolResult({
        messages: serializeRows(result.messages, formatOf(typed)),
        nextCursor: result.nextCursor,
        hasMore: result.hasMore,
      })
    }),
}

type GetMessageArgs = { inboxId: string; messageId: string }

const getMessageTool: ToolDefinition = {
  name: 'pibx_sms_get_message',
  scope: 'sms_messages:read',
  config: {
    title: 'Read one text',
    description: 'Returns a single text with its full body.',
    inputSchema: fromJsonSchema<GetMessageArgs>({
      type: 'object',
      properties: {
        inboxId: INBOX_ID,
        messageId: { type: 'string', description: 'The message id.' },
      },
      required: ['inboxId', 'messageId'],
      additionalProperties: false,
    }),
    annotations: READ_ONLY,
  },
  run: async (args: never, principal) =>
    run(async () => {
      const typed = args as GetMessageArgs
      const scope = authorize(principal, 'sms_messages:read')

      const message = await getPhoneMessage(scope, typed.inboxId, typed.messageId)
      if (!message) {
        throw new ToolInputError(`No message with id "${typed.messageId}" was found in inbox "${typed.inboxId}".`)
      }

      return toolResult({ message: serializeMcpPhoneMessageDetailed(message) })
    }),
}

type GetThreadArgs = {
  inboxId: string
  threadId: string
  limit?: number
  cursor?: string
  response_format?: ResponseFormat
}

const getThreadTool: ToolDefinition = {
  name: 'pibx_sms_get_thread',
  scope: 'sms_messages:read',
  config: {
    title: 'Read a whole thread',
    description:
      'Returns the texts of one thread (one counterparty), newest first, so the latest code is on the first page however long the thread is. Page back through older texts with cursor. Replaces listing a thread and then fetching each text.',
    inputSchema: fromJsonSchema<GetThreadArgs>({
      type: 'object',
      properties: {
        inboxId: INBOX_ID,
        threadId: {
          type: 'string',
          description: 'The thread id, from the threadId field of any text in it.',
        },
        limit: LIMIT,
        cursor: CURSOR,
        response_format: RESPONSE_FORMAT,
      },
      required: ['inboxId', 'threadId'],
      additionalProperties: false,
    }),
    annotations: READ_ONLY,
  },
  run: async (args: never, principal) =>
    run(async () => {
      const typed = args as GetThreadArgs
      const scope = authorize(principal, 'sms_messages:read')

      const result = await listPhoneMessages(scope, typed.inboxId, {
        limit: clampLimit(typed.limit),
        cursor: cursorArg(typed.cursor),
        threadId: threadIdArg(typed.threadId),
        grouped: false,
        search: null,
      })
      if (!result) throw inboxNotFound(typed.inboxId)

      return toolResult({
        messages: serializeRows(result.messages, formatOf(typed)),
        hasMore: result.hasMore,
        nextCursor: result.nextCursor,
      })
    }),
}

type GetLatestOtpArgs = { inboxId: string; from?: string; withinMinutes?: number }

const getLatestOtpTool: ToolDefinition = {
  name: 'pibx_sms_get_latest_otp',
  scope: 'sms_messages:read',
  config: {
    title: 'Get the latest one-time code',
    description:
      'Returns the most recent one-time passcode extracted from a text on this number, with the text it came from. Use this for signup and login codes instead of listing texts and reading bodies. A code is extracted when the text arrives or shortly afterwards, so if one is expected and none is found, wait a few seconds and call again.',
    inputSchema: fromJsonSchema<GetLatestOtpArgs>({
      type: 'object',
      properties: {
        inboxId: INBOX_ID,
        from: {
          type: 'string',
          description: 'Only consider texts whose sender contains this substring, e.g. "32665" or "google".',
        },
        withinMinutes: {
          type: 'integer',
          minimum: 1,
          maximum: 1440,
          description:
            'How recent the code must be. Defaults to 15 minutes, because a stale code looks identical to a fresh one and will silently fail wherever it is used.',
        },
      },
      required: ['inboxId'],
      additionalProperties: false,
    }),
    annotations: READ_ONLY,
  },
  run: async (args: never, principal) =>
    run(async () => {
      const typed = args as GetLatestOtpArgs
      const scope = authorize(principal, 'sms_messages:read')

      const windowMinutes = typed.withinMinutes ?? OTP_DEFAULT_WINDOW_MINUTES
      const search = typed.from ? buildSearch({ from: typed.from }) : null

      const result = await findLatestPhoneOtp(scope, typed.inboxId, { search, windowMinutes })
      if (!result) throw inboxNotFound(typed.inboxId)

      if (!result.found) {
        // Distinguishes "nothing arrived" from "something arrived but is stale",
        // because the fix differs: wait and retry, versus request a new code.
        return toolResult({
          otp: null,
          reason: result.stale
            ? `A one-time code was found but it is older than ${windowMinutes} minutes. Request a new one, or raise withinMinutes if an older code is acceptable.`
            : `No message with a one-time code has arrived in the last ${windowMinutes} minutes. If one is expected, wait and call again.`,
        })
      }

      return toolResult({
        otp: result.message.extractedOtp,
        message: serializeMcpPhoneMessageConcise(result.message),
      })
    }),
}

export const SMS_TOOLS: readonly ToolDefinition[] = [
  listInboxesTool,
  listMessagesTool,
  searchMessagesTool,
  getMessageTool,
  getThreadTool,
  getLatestOtpTool,
]

/**
 * The tools a key is shown: those whose scope it holds.
 *
 * Email registers every tool for every key and refuses at call time. Doing the
 * same here would put six more tool descriptions in the context of every
 * existing email-only connection, which costs tokens on each request and changes
 * what those clients see for no benefit. A call to a tool the key was not
 * shown is answered by the SDK as an unknown tool, never with data. `authorize`
 * inside each tool is a second check that cannot be reached through the route
 * today; it stays so a tool cannot be exposed later without one.
 */
export function smsToolsFor(scopes: readonly string[]): readonly ToolDefinition[] {
  const held = new Set(scopes.map(resolveScope))
  return SMS_TOOLS.filter((tool) => held.has(tool.scope))
}

export function registerSmsTools(server: McpServer, principal: ApiKeyPrincipal): void {
  registerTools(server, principal, smsToolsFor(principal.scopes))
}
