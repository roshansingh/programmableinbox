import { beforeAll, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { prisma } from '@/lib/db'
import { createApiKey, createOrgWithUser } from './helpers/auth'

// pibx_sms_* through the real MCP route, key resolution and Postgres (#148).

// Only the limiter is stubbed: it is backed by Redis, which this suite does not
// run, and what is under test here is the tool surface, not rate limiting.
vi.mock('@/lib/security/rate-limit', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/security/rate-limit')>()
  return {
    ...actual,
    consumeRateLimit: async () => ({
      allowed: true,
      limit: 120,
      remaining: 119,
      retryAfterSeconds: 0,
      resetSeconds: 60,
      degraded: false,
      scope: 'mcp',
    }),
  }
})

let POST: typeof import('@/app/api/mcp/route').POST

beforeAll(async () => {
  // Config is memoised per domain on first read, so set the flag before the route loads.
  process.env.MCP_ENABLED = 'true'
  ;({ POST } = await import('@/app/api/mcp/route'))
})

let seq = 0

async function seedInbox(orgId: string, userId: string) {
  seq += 1
  return prisma.phoneInbox.create({
    data: {
      organizationId: orgId,
      userId,
      phoneNumber: `+1415559${String(seq).padStart(4, '0')}`,
      countryCode: 'US',
      status: 'active',
    },
  })
}

async function seedMessage(
  inbox: Awaited<ReturnType<typeof seedInbox>>,
  over: { body: string; otp?: string | null; createdAt?: Date },
) {
  seq += 1
  return prisma.phoneMessage.create({
    data: {
      phoneInboxId: inbox.id,
      organizationId: inbox.organizationId,
      from: '32665',
      to: inbox.phoneNumber,
      body: over.body,
      externalId: `SM${String(seq).padStart(32, '0')}`,
      threadId: `${inbox.id}:32665`,
      extractedOtp: over.otp ?? null,
      createdAt: over.createdAt ?? new Date(),
    },
  })
}

async function rpc(rawKey: string, body: unknown) {
  const request = new NextRequest('http://localhost:4000/api/mcp', {
    method: 'POST',
    headers: {
      authorization: `Bearer ${rawKey}`,
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
    },
    body: JSON.stringify(body),
  })
  const response = await POST(request, { params: Promise.resolve({}) })
  const raw = await response.text()
  const line = raw.split('\n').find((l) => l.startsWith('data: '))
  if (!line) throw new Error(`no data frame (status ${response.status}): ${raw}`)
  return JSON.parse(line.slice('data: '.length))
}

const callTool = (rawKey: string, name: string, args: unknown) =>
  rpc(rawKey, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })

describe('pibx_sms_* over MCP', () => {
  it('reads a code back for a key with the SMS scopes', async () => {
    const a = await createOrgWithUser()
    const { rawKey } = await createApiKey(a.org.id, a.user.id, ['sms_inboxes:read', 'sms_messages:read'])
    const inbox = await seedInbox(a.org.id, a.user.id)
    await seedMessage(inbox, { body: 'Your Google verification code is 482913.', otp: '482913' })

    const listed = await callTool(rawKey, 'pibx_sms_list_inboxes', {})
    expect(JSON.parse(listed.result.content[0].text).inboxes[0]).toMatchObject({ id: inbox.id })

    const otp = await callTool(rawKey, 'pibx_sms_get_latest_otp', { inboxId: inbox.id })
    expect(otp.result.isError).toBeFalsy()
    expect(JSON.parse(otp.result.content[0].text)).toMatchObject({
      otp: '482913',
      message: { from: '32665', extractedOtp: '482913' },
    })
  })

  it('does not reveal another organization number', async () => {
    const a = await createOrgWithUser()
    const b = await createOrgWithUser()
    const { rawKey } = await createApiKey(a.org.id, a.user.id, ['sms_inboxes:read', 'sms_messages:read'])
    const theirs = await seedInbox(b.org.id, b.user.id)
    await seedMessage(theirs, { body: 'secret 111111', otp: '111111' })

    const result = await callTool(rawKey, 'pibx_sms_get_latest_otp', { inboxId: theirs.id })

    expect(result.result.isError).toBe(true)
    expect(result.result.content[0].text).not.toContain('111111')
    expect(result.result.content[0].text).toContain('pibx_sms_list_inboxes')
  })

  it('shows an email-only key no SMS tools, and refuses a direct call to one', async () => {
    const a = await createOrgWithUser()
    const { rawKey } = await createApiKey(a.org.id, a.user.id, ['email_inboxes:read', 'email_messages:read'])
    const inbox = await seedInbox(a.org.id, a.user.id)
    await seedMessage(inbox, { body: 'code 222222', otp: '222222' })

    const listed = await rpc(rawKey, { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} })
    const names: string[] = listed.result.tools.map((t: { name: string }) => t.name)
    expect(names.some((n) => n.startsWith('pibx_sms_'))).toBe(false)

    // A client that cached an older list gets "unknown tool" from the SDK, never data.
    const refused = await callTool(rawKey, 'pibx_sms_get_latest_otp', { inboxId: inbox.id })
    expect(JSON.stringify(refused)).not.toContain('222222')
    expect(JSON.stringify(refused)).toMatch(/not found/i)
    expect(refused.result?.content?.[0]?.text ?? refused.error?.message).toContain('pibx_sms_get_latest_otp')
  })

  it('rejects arguments the schema does not declare', async () => {
    const a = await createOrgWithUser()
    const { rawKey } = await createApiKey(a.org.id, a.user.id, ['sms_messages:read'])
    const inbox = await seedInbox(a.org.id, a.user.id)

    const result = await callTool(rawKey, 'pibx_sms_search_messages', { inboxId: inbox.id, q: 'x', tags: ['t'] })

    // The SDK rejects it as an input validation error before the handler runs.
    const message = result.result?.content?.[0]?.text ?? result.error?.message ?? ''
    expect(result.result?.isError === true || result.error !== undefined).toBe(true)
    expect(message).toMatch(/input validation error/i)
  })
})
