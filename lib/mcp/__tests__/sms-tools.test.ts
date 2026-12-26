import { beforeEach, describe, expect, it, vi } from 'vitest'

const listPhoneInboxesMock = vi.fn()
const listPhoneMessagesMock = vi.fn()
const getPhoneMessageMock = vi.fn()
const findLatestPhoneOtpMock = vi.fn()

vi.mock('@/lib/services/phone-inbox', () => ({
  listPhoneInboxes: (...a: unknown[]) => listPhoneInboxesMock(...a),
}))
vi.mock('@/lib/services/phone-message', () => ({
  listPhoneMessages: (...a: unknown[]) => listPhoneMessagesMock(...a),
  getPhoneMessage: (...a: unknown[]) => getPhoneMessageMock(...a),
  findLatestPhoneOtp: (...a: unknown[]) => findLatestPhoneOtpMock(...a),
}))
// tools.ts, which the SMS tools share helpers with, imports the email service.
vi.mock('@/lib/services/email-inbox', () => ({
  listInboxes: vi.fn(),
  listMessages: vi.fn(),
  getMessage: vi.fn(),
  createInbox: vi.fn(),
  updateInboxForWrite: vi.fn(),
  findLatestOtp: vi.fn(),
  OTP_DEFAULT_WINDOW_MINUTES: 15,
}))

import { SMS_TOOLS, smsToolsFor } from '../sms-tools'
import { encodeCursor } from '@/lib/pagination/cursor'
import type { ApiKeyPrincipal } from '@/lib/auth/principals'

const KEY: ApiKeyPrincipal = {
  kind: 'apiKey',
  apiKeyId: 'key_1',
  organizationId: 'org_1',
  userId: 'user_1',
  scopes: ['sms_inboxes:read', 'sms_messages:read'],
}

const ORG_SCOPE = { organizationIds: ['org_1'] }
const INBOX_ID = '0197b8e0-6c1a-7a3e-8f10-2b4c5d6e7f80'
const MSG_ID = '0197b8e0-6c1a-7a3e-8f10-2b4c5d6e7f81'

function tool(name: string) {
  const found = SMS_TOOLS.find((t) => t.name === name)
  if (!found) throw new Error(`no tool named ${name}`)
  return found
}

function jsonSchemaOf(name: string): {
  type?: string
  properties: Record<string, unknown>
  required?: string[]
  additionalProperties?: boolean
} {
  const schema = tool(name).config.inputSchema as unknown as {
    '~standard': { jsonSchema: { input: (options: { target: string }) => Record<string, unknown> } }
  }
  return schema['~standard'].jsonSchema.input({ target: 'draft-2020-12' }) as ReturnType<typeof jsonSchemaOf>
}

async function call(name: string, args: unknown, principal: ApiKeyPrincipal = KEY) {
  return tool(name).run(args as never, principal)
}

function payload(result: { content: Array<{ text: string }>; isError?: boolean }) {
  expect(result.isError).toBeFalsy()
  return JSON.parse(result.content[0].text)
}

function text(result: { content: Array<{ text: string }> }) {
  return result.content[0].text
}

function row(overrides: Record<string, unknown> = {}) {
  return {
    id: MSG_ID,
    phoneInboxId: INBOX_ID,
    threadId: `${INBOX_ID}:32665`,
    from: '32665',
    to: '+14155550123',
    body: 'Your Google verification code is 482913.',
    mediaCount: 0,
    isRead: false,
    categories: ['Security'],
    extractedOtp: '482913',
    metadata: { links: [] },
    createdAt: new Date('2026-12-03T00:00:00.000Z'),
    ...overrides,
  }
}

beforeEach(() => {
  vi.resetAllMocks()
  listPhoneMessagesMock.mockResolvedValue({ messages: [], nextCursor: null, hasMore: false })
})

describe('tool surface', () => {
  it('exposes exactly the six documented tools, all pibx_sms_ prefixed', () => {
    expect(SMS_TOOLS.map((t) => t.name)).toEqual([
      'pibx_sms_list_inboxes',
      'pibx_sms_list_messages',
      'pibx_sms_search_messages',
      'pibx_sms_get_message',
      'pibx_sms_get_thread',
      'pibx_sms_get_latest_otp',
    ])
  })

  it('is read-only in every tool: the epic is receive-only', () => {
    for (const t of SMS_TOOLS) {
      expect(t.config.annotations).toMatchObject({
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      })
      expect(t.scope.endsWith(':read')).toBe(true)
    }
  })

  it('declares no root-level anyOf/oneOf/allOf, rejects unknown arguments, and describes each tool', () => {
    for (const t of SMS_TOOLS) {
      const json = jsonSchemaOf(t.name)
      expect(json.type).toBe('object')
      expect(json).not.toHaveProperty('anyOf')
      expect(json).not.toHaveProperty('oneOf')
      expect(json).not.toHaveProperty('allOf')
      expect(json.additionalProperties).toBe(false)
      expect((t.config.description as string).length).toBeGreaterThan(40)
    }
  })

  it('has no grouped on search and no tags anywhere, because a text has none', () => {
    expect(jsonSchemaOf('pibx_sms_search_messages').properties).not.toHaveProperty('grouped')
    expect(jsonSchemaOf('pibx_sms_list_messages').properties).toHaveProperty('grouped')
    for (const t of SMS_TOOLS) expect(jsonSchemaOf(t.name).properties).not.toHaveProperty('tags')
  })

  it('requires inboxId on every tool that reads one', () => {
    for (const name of [
      'pibx_sms_list_messages',
      'pibx_sms_search_messages',
      'pibx_sms_get_message',
      'pibx_sms_get_thread',
      'pibx_sms_get_latest_otp',
    ]) {
      expect(jsonSchemaOf(name).required).toContain('inboxId')
    }
  })

  it('points at its own list tool, not the email one', () => {
    expect(tool('pibx_sms_list_messages').config.description).not.toMatch(/pibx_email_/)
    expect(jsonSchemaOf('pibx_sms_list_messages').properties.inboxId).toMatchObject({
      description: expect.stringContaining('pibx_sms_list_inboxes'),
    })
  })
})

describe('which tools a key is shown', () => {
  const names = (scopes: string[]) => smsToolsFor(scopes).map((t) => t.name)

  it('shows an email-only key nothing, so its tool list is unchanged', () => {
    expect(names(['email_inboxes:read', 'email_messages:read'])).toEqual([])
  })

  it('shows the message tools to a messages-only key, without list_inboxes', () => {
    expect(names(['sms_messages:read'])).toEqual([
      'pibx_sms_list_messages',
      'pibx_sms_search_messages',
      'pibx_sms_get_message',
      'pibx_sms_get_thread',
      'pibx_sms_get_latest_otp',
    ])
  })

  it('shows list_inboxes alone to an inboxes-only key', () => {
    expect(names(['sms_inboxes:read'])).toEqual(['pibx_sms_list_inboxes'])
  })

  it('shows all six to a key with both', () => {
    expect(names(['sms_inboxes:read', 'sms_messages:read'])).toHaveLength(6)
  })
})

describe('scope enforcement', () => {
  it('refuses a call the key lacks the scope for, without touching the service', async () => {
    const emailOnly: ApiKeyPrincipal = { ...KEY, scopes: ['email_inboxes:read', 'email_messages:read'] }

    const result = await call('pibx_sms_list_messages', { inboxId: INBOX_ID }, emailOnly)

    expect(result.isError).toBe(true)
    expect(text(result)).toContain('sms_messages:read')
    expect(listPhoneMessagesMock).not.toHaveBeenCalled()
  })

  it('does not let one SMS scope stand in for the other', async () => {
    const inboxesOnly: ApiKeyPrincipal = { ...KEY, scopes: ['sms_inboxes:read'] }
    const messagesOnly: ApiKeyPrincipal = { ...KEY, scopes: ['sms_messages:read'] }

    expect((await call('pibx_sms_list_messages', { inboxId: INBOX_ID }, inboxesOnly)).isError).toBe(true)
    expect((await call('pibx_sms_list_inboxes', {}, messagesOnly)).isError).toBe(true)
    expect(listPhoneMessagesMock).not.toHaveBeenCalled()
    expect(listPhoneInboxesMock).not.toHaveBeenCalled()
  })

  it('passes only an organization scope to the service, never the principal', async () => {
    await call('pibx_sms_list_messages', { inboxId: INBOX_ID })
    expect(listPhoneMessagesMock.mock.calls[0][0]).toEqual(ORG_SCOPE)
  })
})

describe('pibx_sms_list_inboxes', () => {
  it('serializes through the MCP allowlist', async () => {
    listPhoneInboxesMock.mockResolvedValue([
      {
        id: INBOX_ID,
        organizationId: 'org_1',
        userId: 'user_1',
        phoneNumber: '+14155550123',
        countryCode: 'US',
        status: 'active',
        providerId: 'PN1',
        capabilities: {},
        createdAt: new Date('2026-12-01T00:00:00.000Z'),
        updatedAt: new Date('2026-12-01T00:00:00.000Z'),
      },
    ])

    const data = payload(await call('pibx_sms_list_inboxes', {}))

    expect(listPhoneInboxesMock).toHaveBeenCalledWith(ORG_SCOPE)
    expect(data.inboxes).toEqual([
      {
        id: INBOX_ID,
        phoneNumber: '+14155550123',
        countryCode: 'US',
        status: 'active',
        createdAt: '2026-12-01T00:00:00.000Z',
      },
    ])
  })
})

describe('pibx_sms_list_messages', () => {
  it('lists with the defaults, never searches, and returns concise rows', async () => {
    listPhoneMessagesMock.mockResolvedValue({ messages: [row()], nextCursor: null, hasMore: false })

    const data = payload(await call('pibx_sms_list_messages', { inboxId: INBOX_ID }))

    expect(listPhoneMessagesMock).toHaveBeenCalledWith(ORG_SCOPE, INBOX_ID, {
      limit: 50,
      cursor: null,
      threadId: null,
      grouped: false,
      search: null,
    })
    expect(data.messages[0]).toMatchObject({ from: '32665', extractedOtp: '482913', snippet: expect.any(String) })
    expect(data.messages[0]).not.toHaveProperty('body')
    expect(data.messages[0]).not.toHaveProperty('metadata')
  })

  it('returns full bodies only when asked', async () => {
    listPhoneMessagesMock.mockResolvedValue({ messages: [row()], nextCursor: null, hasMore: false })

    const data = payload(await call('pibx_sms_list_messages', { inboxId: INBOX_ID, response_format: 'detailed' }))

    expect(data.messages[0]).toMatchObject({ body: 'Your Google verification code is 482913.' })
    expect(data.messages[0]).not.toHaveProperty('snippet')
  })

  it('clamps an out-of-range limit and passes grouped and threadId through', async () => {
    await call('pibx_sms_list_messages', { inboxId: INBOX_ID, limit: 9999, grouped: true, threadId: 't1' })

    expect(listPhoneMessagesMock.mock.calls[0][2]).toMatchObject({ limit: 100, grouped: true, threadId: 't1' })
  })

  it('reports a bad cursor, and one Postgres could not cast, as correctable errors', async () => {
    const garbage = await call('pibx_sms_list_messages', { inboxId: INBOX_ID, cursor: 'garbage' })
    expect(garbage.isError).toBe(true)
    expect(text(garbage)).toMatch(/cursor/i)

    const notAUuid = encodeCursor({ createdAt: new Date(), id: 'nope' })
    const unusable = await call('pibx_sms_list_messages', { inboxId: INBOX_ID, cursor: notAUuid })
    expect(unusable.isError).toBe(true)

    expect(listPhoneMessagesMock).not.toHaveBeenCalled()
  })

  it('rejects a threadId with a NUL byte instead of letting Postgres 500', async () => {
    const result = await call('pibx_sms_list_messages', { inboxId: INBOX_ID, threadId: 'a\u0000b' })
    expect(result.isError).toBe(true)
    expect(listPhoneMessagesMock).not.toHaveBeenCalled()
  })

  it('reports an inbox it cannot see without revealing whether it exists', async () => {
    listPhoneMessagesMock.mockResolvedValue(null)

    const result = await call('pibx_sms_list_messages', { inboxId: INBOX_ID })

    expect(result.isError).toBe(true)
    expect(text(result)).toContain(`"${INBOX_ID}"`)
    expect(text(result)).toContain('pibx_sms_list_inboxes')
  })
})

describe('pibx_sms_search_messages', () => {
  it('routes every filter through the shared parser and never groups', async () => {
    await call('pibx_sms_search_messages', { inboxId: INBOX_ID, q: 'code', from: '32665', categories: ['Security'] })

    expect(listPhoneMessagesMock.mock.calls[0][2]).toMatchObject({
      grouped: false,
      search: { q: 'code', from: '32665', tags: [], categories: ['Security'] },
    })
  })

  it('directs a caller who supplied no filter to the listing tool', async () => {
    const result = await call('pibx_sms_search_messages', { inboxId: INBOX_ID })

    expect(result.isError).toBe(true)
    expect(text(result)).toContain('pibx_sms_list_messages')
    expect(listPhoneMessagesMock).not.toHaveBeenCalled()
  })

  it('enforces the parser caps and refuses NUL', async () => {
    const long = await call('pibx_sms_search_messages', { inboxId: INBOX_ID, q: 'x'.repeat(201) })
    expect(long.isError).toBe(true)

    const nul = await call('pibx_sms_search_messages', { inboxId: INBOX_ID, from: 'a\u0000b' })
    expect(nul.isError).toBe(true)
    expect(listPhoneMessagesMock).not.toHaveBeenCalled()
  })

  it('searches within a thread', async () => {
    await call('pibx_sms_search_messages', { inboxId: INBOX_ID, q: 'code', threadId: 't1' })
    expect(listPhoneMessagesMock.mock.calls[0][2]).toMatchObject({ threadId: 't1', grouped: false })
  })
})

describe('pibx_sms_get_message', () => {
  it('returns the full body', async () => {
    getPhoneMessageMock.mockResolvedValue(row())

    const data = payload(await call('pibx_sms_get_message', { inboxId: INBOX_ID, messageId: MSG_ID }))

    expect(getPhoneMessageMock).toHaveBeenCalledWith(ORG_SCOPE, INBOX_ID, MSG_ID)
    expect(data.message).toMatchObject({ id: MSG_ID, body: 'Your Google verification code is 482913.' })
  })

  it('reports a missing text as a correctable error', async () => {
    getPhoneMessageMock.mockResolvedValue(null)

    const result = await call('pibx_sms_get_message', { inboxId: INBOX_ID, messageId: MSG_ID })

    expect(result.isError).toBe(true)
    expect(text(result)).toContain(MSG_ID)
  })
})

describe('pibx_sms_get_thread', () => {
  it('asks the service for one thread, which orders it newest first', async () => {
    await call('pibx_sms_get_thread', { inboxId: INBOX_ID, threadId: 't1', limit: 10 })

    expect(listPhoneMessagesMock).toHaveBeenCalledWith(ORG_SCOPE, INBOX_ID, {
      limit: 10,
      cursor: null,
      threadId: 't1',
      grouped: false,
      search: null,
    })
  })

  it('accepts the nextCursor it returns, so a long thread can be paged', async () => {
    expect(jsonSchemaOf('pibx_sms_get_thread').properties).toHaveProperty('cursor')

    const cursor = encodeCursor({ createdAt: new Date('2026-12-01T00:00:00Z'), id: MSG_ID })
    await call('pibx_sms_get_thread', { inboxId: INBOX_ID, threadId: 't1', cursor })

    expect(listPhoneMessagesMock.mock.calls[0][2].cursor).toMatchObject({ id: MSG_ID })
  })

  it('refuses an unusable cursor like the listing tools do', async () => {
    const bad = encodeCursor({ createdAt: new Date(), id: 'nope' })
    const result = await call('pibx_sms_get_thread', { inboxId: INBOX_ID, threadId: 't1', cursor: bad })

    expect(result.isError).toBe(true)
    expect(listPhoneMessagesMock).not.toHaveBeenCalled()
  })
})

describe('pibx_sms_get_latest_otp', () => {
  it('returns the code and the text it came from', async () => {
    findLatestPhoneOtpMock.mockResolvedValue({ found: true, message: row() })

    const data = payload(await call('pibx_sms_get_latest_otp', { inboxId: INBOX_ID }))

    expect(data.otp).toBe('482913')
    expect(data.message).toMatchObject({ from: '32665', extractedOtp: '482913' })
    expect(findLatestPhoneOtpMock).toHaveBeenCalledWith(ORG_SCOPE, INBOX_ID, { search: null, windowMinutes: 15 })
  })

  it('reports a stale code distinctly from none', async () => {
    findLatestPhoneOtpMock.mockResolvedValueOnce({ found: false, stale: true })
    findLatestPhoneOtpMock.mockResolvedValueOnce({ found: false, stale: false })

    const stale = payload(await call('pibx_sms_get_latest_otp', { inboxId: INBOX_ID }))
    const none = payload(await call('pibx_sms_get_latest_otp', { inboxId: INBOX_ID }))

    expect(stale.otp).toBeNull()
    expect(stale.reason).toMatch(/older than 15 minutes/)
    expect(none.otp).toBeNull()
    expect(none.reason).toMatch(/No message with a one-time code/)
  })

  it('errors when the inbox is not visible', async () => {
    findLatestPhoneOtpMock.mockResolvedValue(null)
    expect((await call('pibx_sms_get_latest_otp', { inboxId: INBOX_ID })).isError).toBe(true)
  })

  it('passes withinMinutes and a sender filter through', async () => {
    findLatestPhoneOtpMock.mockResolvedValue({ found: false, stale: false })

    await call('pibx_sms_get_latest_otp', { inboxId: INBOX_ID, withinMinutes: 5, from: 'google' })

    expect(findLatestPhoneOtpMock.mock.calls[0][2]).toMatchObject({
      windowMinutes: 5,
      search: { q: null, from: 'google', tags: [], categories: [] },
    })
  })

  it('refuses a NUL byte in the sender filter', async () => {
    const result = await call('pibx_sms_get_latest_otp', { inboxId: INBOX_ID, from: 'a\u0000b' })
    expect(result.isError).toBe(true)
    expect(findLatestPhoneOtpMock).not.toHaveBeenCalled()
  })
})

describe('nothing here can change anything', () => {
  it('exposes no tool whose name suggests a write', () => {
    for (const t of SMS_TOOLS) {
      expect(t.name).not.toMatch(/create|update|delete|send|release|purchase|reply/)
    }
  })
})
