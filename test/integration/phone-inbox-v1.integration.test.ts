import { describe, expect, it } from 'vitest'
import { GET as listInboxes } from '@/app/api/v1/phoneInbox/route'
import { GET as getInbox } from '@/app/api/v1/phoneInbox/[id]/route'
import { GET as listMessages } from '@/app/api/v1/phoneInbox/[id]/messages/route'
import { GET as getMessage } from '@/app/api/v1/phoneInbox/[id]/messages/[messageId]/route'
import { GET as getOtp } from '@/app/api/v1/phoneInbox/[id]/otp/route'
import { prisma } from '@/lib/db'
import { encodeCursor } from '@/lib/pagination/cursor'
import { createApiKey, createOrgWithUser } from './helpers/auth'
import { jsonRequest, params } from './helpers/request'

// GET /api/v1/phoneInbox/** (#148), through the real handlers, keys and Postgres.

const ALL = ['sms_inboxes:read', 'sms_messages:read']
const BASE = 'http://localhost/api/v1/phoneInbox'

let seq = 0

async function seedInbox(orgId: string, userId: string, status: 'pending' | 'active' | 'released' = 'active') {
  seq += 1
  return prisma.phoneInbox.create({
    data: {
      organizationId: orgId,
      userId,
      phoneNumber: `+1415558${String(seq).padStart(4, '0')}`,
      countryCode: 'US',
      status,
    },
  })
}

type Inbox = Awaited<ReturnType<typeof seedInbox>>

async function msg(
  inbox: Inbox,
  from: string,
  at: Date | string,
  over: { body?: string; otp?: string | null; categories?: string[]; deletedAt?: Date | null } = {},
) {
  seq += 1
  return prisma.phoneMessage.create({
    data: {
      phoneInboxId: inbox.id,
      organizationId: inbox.organizationId,
      from,
      to: inbox.phoneNumber,
      body: over.body ?? `message ${seq}`,
      externalId: `SM${String(seq).padStart(32, '0')}`,
      threadId: `${inbox.id}:${from}`,
      extractedOtp: over.otp ?? null,
      categories: over.categories ?? [],
      deletedAt: over.deletedAt ?? null,
      createdAt: new Date(at),
    },
  })
}

async function setup(scopes: string[] = ALL) {
  const a = await createOrgWithUser()
  const key = await createApiKey(a.org.id, a.user.id, scopes)
  const inbox = await seedInbox(a.org.id, a.user.id)
  return { ...a, key: key.rawKey, inbox }
}

const get = (url: string, credential?: string) => jsonRequest(url, { credential })
const minutesAgo = (n: number) => new Date(Date.now() - n * 60_000)

describe('authentication and scopes', () => {
  it('401 without a key, and for a session JWT', async () => {
    const { inbox, token } = await setup()
    const url = `${BASE}/${inbox.id}/messages`

    expect((await listMessages(get(url), params({ id: inbox.id }))).status).toBe(401)
    expect((await listMessages(get(url, token), params({ id: inbox.id }))).status).toBe(401)
    expect((await listInboxes(get(BASE))).status).toBe(401)
  })

  it('403s a key holding only email scopes on every route', async () => {
    const { key, inbox } = await setup(['email_inboxes:read', 'email_messages:read'])
    const m = await msg(inbox, '32665', minutesAgo(1), { otp: '123456' })

    expect((await listInboxes(get(BASE, key))).status).toBe(403)
    expect((await getInbox(get(`${BASE}/${inbox.id}`, key), params({ id: inbox.id }))).status).toBe(403)
    expect((await listMessages(get(`${BASE}/${inbox.id}/messages`, key), params({ id: inbox.id }))).status).toBe(403)
    expect(
      (await getMessage(get(`${BASE}/${inbox.id}/messages/${m.id}`, key), params({ id: inbox.id, messageId: m.id })))
        .status,
    ).toBe(403)
    expect((await getOtp(get(`${BASE}/${inbox.id}/otp`, key), params({ id: inbox.id }))).status).toBe(403)
  })

  it('separates the two SMS scopes: inbox routes need sms_inboxes:read, message routes sms_messages:read', async () => {
    const inboxesOnly = await setup(['sms_inboxes:read'])
    const messagesOnly = await setup(['sms_messages:read'])
    await msg(inboxesOnly.inbox, '32665', minutesAgo(1), { otp: '123456' })

    expect((await listInboxes(get(BASE, inboxesOnly.key))).status).toBe(200)
    expect(
      (await listMessages(get(`${BASE}/${inboxesOnly.inbox.id}/messages`, inboxesOnly.key), params({ id: inboxesOnly.inbox.id })))
        .status,
    ).toBe(403)
    expect(
      (await getOtp(get(`${BASE}/${inboxesOnly.inbox.id}/otp`, inboxesOnly.key), params({ id: inboxesOnly.inbox.id })))
        .status,
    ).toBe(403)

    expect((await listInboxes(get(BASE, messagesOnly.key))).status).toBe(403)
    expect(
      (await listMessages(get(`${BASE}/${messagesOnly.inbox.id}/messages`, messagesOnly.key), params({ id: messagesOnly.inbox.id })))
        .status,
    ).toBe(200)
  })
})

describe('GET /api/v1/phoneInbox', () => {
  it('lists the organization numbers newest first, live ones only, and only its own', async () => {
    const a = await setup()
    const b = await setup()
    const second = await seedInbox(a.org.id, a.user.id)
    await seedInbox(a.org.id, a.user.id, 'released')

    const res = await listInboxes(get(BASE, a.key))
    const { data } = await res.json()

    expect(res.status).toBe(200)
    expect(data.map((i: { id: string }) => i.id)).toEqual([second.id, a.inbox.id])
    expect(data.map((i: { id: string }) => i.id)).not.toContain(b.inbox.id)
  })

  it('publishes the allowlisted fields and not who bought the number', async () => {
    const a = await setup()
    const { data } = await (await listInboxes(get(BASE, a.key))).json()

    expect(Object.keys(data[0]).sort()).toEqual([
      'countryCode',
      'createdAt',
      'id',
      'organizationId',
      'phoneNumber',
      'status',
      'updatedAt',
    ])
  })
})

describe('GET /api/v1/phoneInbox/[id]', () => {
  it('returns the inbox, including a pending one', async () => {
    const a = await setup()
    const pending = await seedInbox(a.org.id, a.user.id, 'pending')

    const res = await getInbox(get(`${BASE}/${pending.id}`, a.key), params({ id: pending.id }))
    expect(res.status).toBe(200)
    expect((await res.json()).data).toMatchObject({ id: pending.id, status: 'pending' })
  })

  it('is 404 for another organization, a released number and a malformed id', async () => {
    const a = await setup()
    const b = await setup()
    const released = await seedInbox(a.org.id, a.user.id, 'released')

    for (const id of [b.inbox.id, released.id, 'not-a-uuid']) {
      const res = await getInbox(get(`${BASE}/${id}`, a.key), params({ id }))
      expect(res.status).toBe(404)
    }
  })
})

describe('GET /api/v1/phoneInbox/[id]/messages', () => {
  const list = (a: { key: string; inbox: Inbox }, query = '') =>
    listMessages(get(`${BASE}/${a.inbox.id}/messages${query}`, a.key), params({ id: a.inbox.id }))

  it('lists newest first and pages with nextCursor', async () => {
    const a = await setup()
    await msg(a.inbox, '32665', '2026-12-01T10:00:00Z', { body: 'one' })
    await msg(a.inbox, '32665', '2026-12-01T11:00:00Z', { body: 'two' })
    await msg(a.inbox, '32665', '2026-12-01T12:00:00Z', { body: 'three' })

    const first = (await (await list(a, '?limit=2')).json()).data
    expect(first.messages.map((m: { body: string }) => m.body)).toEqual(['three', 'two'])
    expect(first.hasMore).toBe(true)

    const second = (await (await list(a, `?limit=2&cursor=${encodeURIComponent(first.nextCursor)}`)).json()).data
    expect(second.messages.map((m: { body: string }) => m.body)).toEqual(['one'])
    expect(second.hasMore).toBe(false)
    expect(second.nextCursor).toBeNull()
  })

  it('returns a thread newest first and never a deleted text', async () => {
    const a = await setup()
    await msg(a.inbox, '32665', '2026-12-01T10:00:00Z', { body: 'a' })
    await msg(a.inbox, '11111', '2026-12-01T10:30:00Z', { body: 'x' })
    await msg(a.inbox, '32665', '2026-12-01T11:00:00Z', { body: 'b' })
    await msg(a.inbox, '32665', '2026-12-01T12:00:00Z', { body: 'gone', deletedAt: new Date() })

    const res = await list(a, `?threadId=${encodeURIComponent(`${a.inbox.id}:32665`)}`)
    expect((await res.json()).data.messages.map((m: { body: string }) => m.body)).toEqual(['b', 'a'])
  })

  it('pages the grouped view with a cursor', async () => {
    const a = await setup()
    await msg(a.inbox, '1', '2026-12-01T10:00:00Z', { body: 'one' })
    await msg(a.inbox, '2', '2026-12-01T11:00:00Z', { body: 'two' })

    const first = (await (await list(a, '?grouped=true&limit=1')).json()).data
    expect(first.messages.map((m: { body: string }) => m.body)).toEqual(['two'])

    const second = (await (await list(a, `?grouped=true&limit=1&cursor=${encodeURIComponent(first.nextCursor)}`)).json()).data
    expect(second.messages.map((m: { body: string }) => m.body)).toEqual(['one'])
  })

  it('groups by counterparty with threadCount', async () => {
    const a = await setup()
    await msg(a.inbox, '32665', '2026-12-01T10:00:00Z', { body: 'old' })
    await msg(a.inbox, '32665', '2026-12-01T12:00:00Z', { body: 'new' })

    const { data } = await (await list(a, '?grouped=true')).json()
    expect(data.messages).toHaveLength(1)
    expect(data.messages[0]).toMatchObject({ body: 'new', threadCount: 2 })
    expect(Object.keys(data.messages[0])).not.toContain('unreadCount')
  })

  it('publishes the allowlisted message fields only', async () => {
    const a = await setup()
    await msg(a.inbox, '32665', '2026-12-01T10:00:00Z', { otp: '482913', categories: ['Security'] })

    const { data } = await (await list(a)).json()
    expect(Object.keys(data.messages[0]).sort()).toEqual([
      'body',
      'categories',
      'createdAt',
      'extractedOtp',
      'from',
      'id',
      'isRead',
      'mediaCount',
      'phoneInboxId',
      'threadId',
      'to',
    ])
  })

  it('never returns a soft-deleted message', async () => {
    const a = await setup()
    await msg(a.inbox, '32665', '2026-12-01T10:00:00Z', { body: 'kept' })
    await msg(a.inbox, '32665', '2026-12-01T11:00:00Z', { body: 'gone', deletedAt: new Date() })

    const { data } = await (await list(a)).json()
    expect(data.messages.map((m: { body: string }) => m.body)).toEqual(['kept'])
  })

  describe('search', () => {
    it('filters by q, from and categories', async () => {
      const a = await setup()
      await msg(a.inbox, '32665', '2026-12-01T10:00:00Z', { body: 'Google code 111111', categories: ['Security'] })
      await msg(a.inbox, 'AMZN', '2026-12-01T11:00:00Z', { body: 'Order shipped', categories: ['Orders'] })

      const bodies = async (query: string) =>
        (await (await list(a, query)).json()).data.messages.map((m: { body: string }) => m.body)

      expect(await bodies('?q=google')).toEqual(['Google code 111111'])
      expect(await bodies('?from=amz')).toEqual(['Order shipped'])
      expect(await bodies('?categories=Security,Orders')).toHaveLength(2)
      expect(await bodies('?categories=Security&from=amz')).toEqual([])
    })

    it('treats % in q literally', async () => {
      const a = await setup()
      await msg(a.inbox, '32665', '2026-12-01T10:00:00Z', { body: 'plain' })

      const { data } = await (await list(a, '?q=%25')).json()
      expect(data.messages).toEqual([])
    })

    it('400s tags, which a text does not have', async () => {
      const a = await setup()
      const res = await list(a, '?tags=billing')
      expect(res.status).toBe(400)
      expect((await res.json()).message).toMatch(/tags/)
    })

    it('400s search combined with grouped=true', async () => {
      const a = await setup()
      expect((await list(a, '?q=code&grouped=true')).status).toBe(400)
    })

    it('400s a NUL byte, which Postgres would reject as a 500', async () => {
      const a = await setup()
      expect((await list(a, '?q=a%00b')).status).toBe(400)
      expect((await list(a, '?threadId=a%00b')).status).toBe(400)
    })
  })

  it('400s a malformed cursor and one Postgres could not cast', async () => {
    const a = await setup()
    expect((await list(a, '?cursor=garbage')).status).toBe(400)

    const notAUuid = encodeCursor({ createdAt: new Date(), id: 'nope' })
    expect((await list(a, `?cursor=${encodeURIComponent(notAUuid)}`)).status).toBe(400)

    // A valid id with an instant outside what timestamptz can hold.
    const farFuture = encodeCursor({
      createdAt: new Date(253_402_300_800_000),
      id: '0197b8e0-6c1a-7a3e-8f10-2b4c5d6e7f80',
    })
    expect((await list(a, `?cursor=${encodeURIComponent(farFuture)}`)).status).toBe(400)
    expect((await list(a, `?grouped=true&cursor=${encodeURIComponent(farFuture)}`)).status).toBe(400)
  })

  it('is 404 for another organization, a released number and a malformed id', async () => {
    const a = await setup()
    const b = await setup()
    const released = await seedInbox(a.org.id, a.user.id, 'released')

    for (const id of [b.inbox.id, released.id, 'not-a-uuid']) {
      const res = await listMessages(get(`${BASE}/${id}/messages`, a.key), params({ id }))
      expect(res.status).toBe(404)
    }
  })
})

describe('GET /api/v1/phoneInbox/[id]/messages/[messageId]', () => {
  const read = (a: { key: string }, inboxId: string, messageId: string) =>
    getMessage(get(`${BASE}/${inboxId}/messages/${messageId}`, a.key), params({ id: inboxId, messageId }))

  it('returns the message', async () => {
    const a = await setup()
    const m = await msg(a.inbox, '32665', '2026-12-01T10:00:00Z', { body: 'hi', otp: '482913' })

    const res = await read(a, a.inbox.id, m.id)
    expect(res.status).toBe(200)
    expect((await res.json()).data).toMatchObject({ id: m.id, body: 'hi', extractedOtp: '482913' })
  })

  it('is 404 for a deleted message, another inbox, another organization and malformed ids', async () => {
    const a = await setup()
    const b = await setup()
    const other = await seedInbox(a.org.id, a.user.id)
    const deleted = await msg(a.inbox, '32665', '2026-12-01T10:00:00Z', { deletedAt: new Date() })
    const inOther = await msg(other, '32665', '2026-12-01T10:00:00Z')
    const theirs = await msg(b.inbox, '32665', '2026-12-01T10:00:00Z')

    expect((await read(a, a.inbox.id, deleted.id)).status).toBe(404)
    expect((await read(a, a.inbox.id, inOther.id)).status).toBe(404)
    expect((await read(a, b.inbox.id, theirs.id)).status).toBe(404)
    expect((await read(a, a.inbox.id, 'not-a-uuid')).status).toBe(404)
  })
})

describe('GET /api/v1/phoneInbox/[id]/otp', () => {
  const otp = (a: { key: string; inbox: Inbox }, query = '') =>
    getOtp(get(`${BASE}/${a.inbox.id}/otp${query}`, a.key), params({ id: a.inbox.id }))

  it('returns the code and the message it came from', async () => {
    const a = await setup()
    await msg(a.inbox, '32665', minutesAgo(3), { otp: '482913', body: 'Your code is 482913' })

    const res = await otp(a)
    const { data } = await res.json()
    expect(res.status).toBe(200)
    expect(data.otp).toBe('482913')
    expect(data.message).toMatchObject({ from: '32665', extractedOtp: '482913' })
  })

  it('404s differently for a stale code and for none', async () => {
    const stale = await setup()
    const none = await setup()
    await msg(stale.inbox, '32665', minutesAgo(60), { otp: '111111' })
    await msg(none.inbox, '32665', minutesAgo(1), { otp: null })

    const staleRes = await otp(stale)
    const noneRes = await otp(none)
    expect(staleRes.status).toBe(404)
    expect(noneRes.status).toBe(404)
    expect((await staleRes.json()).message).toMatch(/older than 15 minutes/)
    expect((await noneRes.json()).message).toMatch(/No message with a one-time code/)

    // Raising the window turns the stale case into a hit.
    expect((await otp(stale, '?withinMinutes=120')).status).toBe(200)
  })

  it('filters by sender', async () => {
    const a = await setup()
    await msg(a.inbox, 'GOOGLE', minutesAgo(5), { otp: '444444' })
    await msg(a.inbox, 'AMZN', minutesAgo(1), { otp: '555555' })

    expect((await (await otp(a, '?from=google')).json()).data.otp).toBe('444444')
    expect((await (await otp(a)).json()).data.otp).toBe('555555')
  })

  it.each(['0', '1441', '1e2', ' 5', '5.5', '-1', 'abc', ''])('400s withinMinutes=%j', async (value) => {
    const a = await setup()
    await msg(a.inbox, '32665', minutesAgo(1), { otp: '123456' })
    expect((await otp(a, `?withinMinutes=${encodeURIComponent(value)}`)).status).toBe(400)
  })

  it('400s a NUL byte or an over-long value in from', async () => {
    const a = await setup()
    expect((await otp(a, '?from=a%00b')).status).toBe(400)
    expect((await otp(a, `?from=${'x'.repeat(201)}`)).status).toBe(400)
  })

  it('is 404 for another organization and a malformed id, and ignores a deleted message', async () => {
    const a = await setup()
    const b = await setup()
    await msg(b.inbox, '32665', minutesAgo(1), { otp: '999999' })
    await msg(a.inbox, '32665', minutesAgo(1), { otp: '888888', deletedAt: new Date() })

    expect((await getOtp(get(`${BASE}/${b.inbox.id}/otp`, a.key), params({ id: b.inbox.id }))).status).toBe(404)
    expect((await getOtp(get(`${BASE}/not-a-uuid/otp`, a.key), params({ id: 'not-a-uuid' }))).status).toBe(404)
    expect((await otp(a)).status).toBe(404)
  })
})
