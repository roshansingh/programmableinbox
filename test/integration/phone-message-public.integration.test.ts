import { describe, expect, it } from 'vitest'
import { prisma } from '@/lib/db'
import { decodeCursor } from '@/lib/pagination/cursor'
import {
  findLatestPhoneOtp,
  getPhoneMessage,
  listPhoneMessages,
} from '@/lib/services/phone-message'
import type { OrgScope } from '@/lib/services/scope'
import { createOrgWithUser } from './helpers/auth'

// The read functions behind GET /api/v1/phoneInbox and the pibx_sms_* tools (#148).

let seq = 0

async function seedInbox(
  orgId: string,
  userId: string,
  status: 'pending' | 'active' | 'released' = 'active',
) {
  seq += 1
  return prisma.phoneInbox.create({
    data: {
      organizationId: orgId,
      userId,
      phoneNumber: `+1415557${String(seq).padStart(4, '0')}`,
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
  over: {
    body?: string
    otp?: string | null
    categories?: string[]
    deletedAt?: Date | null
  } = {},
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

/** The organization-wide scope a key resolves to (`toOrgScope`): its one organization. */
function scopeFor(orgId: string, _userId?: string): OrgScope {
  return { organizationIds: [orgId] }
}

const NEWEST_FIRST = { limit: 50, cursor: null }

describe('listPhoneMessages', () => {
  it('lists the inbox newest first and pages with the (createdAt, id) cursor', async () => {
    const a = await createOrgWithUser()
    const inbox = await seedInbox(a.org.id, a.user.id)
    const scope = await scopeFor(a.org.id, a.user.id)
    await msg(inbox, '32665', '2026-12-01T10:00:00Z', { body: 'one' })
    await msg(inbox, '11111', '2026-12-01T11:00:00Z', { body: 'two' })
    await msg(inbox, '32665', '2026-12-01T12:00:00Z', { body: 'three' })

    const first = await listPhoneMessages(scope, inbox.id, { limit: 2, cursor: null })
    expect(first?.messages.map((m) => m.body)).toEqual(['three', 'two'])
    expect(first?.hasMore).toBe(true)

    const second = await listPhoneMessages(scope, inbox.id, {
      limit: 2,
      cursor: decodeCursor(first!.nextCursor!),
    })
    expect(second?.messages.map((m) => m.body)).toEqual(['one'])
    expect(second?.hasMore).toBe(false)
    expect(second?.nextCursor).toBeNull()
  })

  it('returns a thread newest first, so the latest texts are on the first page, and pages backwards', async () => {
    const a = await createOrgWithUser()
    const inbox = await seedInbox(a.org.id, a.user.id)
    const scope = await scopeFor(a.org.id, a.user.id)
    await msg(inbox, '32665', '2026-12-01T10:00:00Z', { body: 'a' })
    await msg(inbox, '11111', '2026-12-01T10:30:00Z', { body: 'other thread' })
    await msg(inbox, '32665', '2026-12-01T11:00:00Z', { body: 'b' })
    await msg(inbox, '32665', '2026-12-01T12:00:00Z', { body: 'c' })
    await msg(inbox, '32665', '2026-12-01T13:00:00Z', { body: 'gone', deletedAt: new Date() })

    const threadId = `${inbox.id}:32665`
    const first = await listPhoneMessages(scope, inbox.id, { limit: 2, cursor: null, threadId })
    expect(first?.messages.map((m) => m.body)).toEqual(['c', 'b'])

    const second = await listPhoneMessages(scope, inbox.id, {
      limit: 2,
      cursor: decodeCursor(first!.nextCursor!),
      threadId,
    })
    expect(second?.messages.map((m) => m.body)).toEqual(['a'])
  })

  it('pages the grouped view with a cursor', async () => {
    const a = await createOrgWithUser()
    const inbox = await seedInbox(a.org.id, a.user.id)
    const scope = await scopeFor(a.org.id, a.user.id)
    await msg(inbox, '1', '2026-12-01T10:00:00Z', { body: 'one' })
    await msg(inbox, '2', '2026-12-01T11:00:00Z', { body: 'two' })
    await msg(inbox, '3', '2026-12-01T12:00:00Z', { body: 'three' })

    const first = await listPhoneMessages(scope, inbox.id, { limit: 2, cursor: null, grouped: true })
    expect(first?.messages.map((m) => m.body)).toEqual(['three', 'two'])

    const second = await listPhoneMessages(scope, inbox.id, {
      limit: 2,
      cursor: decodeCursor(first!.nextCursor!),
      grouped: true,
    })
    expect(second?.messages.map((m) => m.body)).toEqual(['one'])
  })

  it('groups to one head per counterparty with threadCount', async () => {
    const a = await createOrgWithUser()
    const inbox = await seedInbox(a.org.id, a.user.id)
    const scope = await scopeFor(a.org.id, a.user.id)
    await msg(inbox, '32665', '2026-12-01T10:00:00Z', { body: 'old' })
    await msg(inbox, '32665', '2026-12-01T12:00:00Z', { body: 'new' })
    await msg(inbox, '11111', '2026-12-01T11:00:00Z', { body: 'other' })

    const result = await listPhoneMessages(scope, inbox.id, { ...NEWEST_FIRST, grouped: true })
    expect(result?.messages.map((m) => m.body)).toEqual(['new', 'other'])
    expect(result?.messages[0]).toMatchObject({ threadCount: 2 })
  })

  it('never returns a soft-deleted message', async () => {
    const a = await createOrgWithUser()
    const inbox = await seedInbox(a.org.id, a.user.id)
    const scope = await scopeFor(a.org.id, a.user.id)
    await msg(inbox, '32665', '2026-12-01T10:00:00Z', { body: 'kept' })
    await msg(inbox, '32665', '2026-12-01T12:00:00Z', { body: 'gone', deletedAt: new Date() })

    const flat = await listPhoneMessages(scope, inbox.id, NEWEST_FIRST)
    expect(flat?.messages.map((m) => m.body)).toEqual(['kept'])

    const searched = await listPhoneMessages(scope, inbox.id, {
      ...NEWEST_FIRST,
      search: { q: 'gone', from: null, tags: [], categories: [] },
    })
    expect(searched?.messages).toEqual([])
  })

  describe('search', () => {
    async function seedSearchable() {
      const a = await createOrgWithUser()
      const inbox = await seedInbox(a.org.id, a.user.id)
      const scope = await scopeFor(a.org.id, a.user.id)
      await msg(inbox, '32665', '2026-12-01T10:00:00Z', {
        body: 'Your Google verification code is 482913.',
        categories: ['Security'],
      })
      await msg(inbox, 'AMZN', '2026-12-01T11:00:00Z', {
        body: 'Your order shipped. 50% off next time_',
        categories: ['Orders'],
      })
      await msg(inbox, '32665', '2026-12-01T12:00:00Z', { body: 'plain note', categories: [] })
      await msg(inbox, '99999', '2026-12-01T09:00:00Z', { body: 'saved to C:\\temp' })
      return { inbox, scope }
    }

    const only = (over: { q?: string; from?: string; categories?: string[] }) => ({
      ...NEWEST_FIRST,
      search: { q: over.q ?? null, from: over.from ?? null, tags: [], categories: over.categories ?? [] },
    })

    it('matches q as a case-insensitive substring of the body', async () => {
      const { inbox, scope } = await seedSearchable()
      const result = await listPhoneMessages(scope, inbox.id, only({ q: 'VERIFICATION CODE' }))
      expect(result?.messages.map((m) => m.body)).toEqual(['Your Google verification code is 482913.'])
    })

    it('treats % and _ in q literally, not as wildcards', async () => {
      const { inbox, scope } = await seedSearchable()

      const percent = await listPhoneMessages(scope, inbox.id, only({ q: '50%' }))
      expect(percent?.messages).toHaveLength(1)

      // Unescaped, `%` alone would match every message.
      const bare = await listPhoneMessages(scope, inbox.id, only({ q: '%' }))
      expect(bare?.messages).toHaveLength(1)

      // Unescaped, `_` would match any one character, so "time_" would also match "timex".
      const underscore = await listPhoneMessages(scope, inbox.id, only({ q: 'e_' }))
      expect(underscore?.messages).toHaveLength(1)

      // A lone backslash is the LIKE escape character; unescaped it would be a
      // dangling escape, not the character in the message.
      const backslash = await listPhoneMessages(scope, inbox.id, only({ q: '\\' }))
      expect(backslash?.messages.map((m) => m.body)).toEqual(['saved to C:\\temp'])

      // The same applies to the sender filter.
      const sender = await listPhoneMessages(scope, inbox.id, only({ from: '%' }))
      expect(sender?.messages).toEqual([])
    })

    it('matches from as a case-insensitive substring of the sender', async () => {
      const { inbox, scope } = await seedSearchable()
      const result = await listPhoneMessages(scope, inbox.id, only({ from: 'amz' }))
      expect(result?.messages.map((m) => m.from)).toEqual(['AMZN'])
    })

    it('matches any listed category, and ANDs across filters', async () => {
      const { inbox, scope } = await seedSearchable()

      const either = await listPhoneMessages(scope, inbox.id, only({ categories: ['Security', 'Orders'] }))
      expect(either?.messages).toHaveLength(2)

      const both = await listPhoneMessages(scope, inbox.id, only({ categories: ['Security', 'Orders'], from: '32665' }))
      expect(both?.messages.map((m) => m.from)).toEqual(['32665'])
    })

    it('searches within one thread and keeps the thread order', async () => {
      const { inbox, scope } = await seedSearchable()
      const result = await listPhoneMessages(scope, inbox.id, {
        ...only({ q: 'e' }),
        threadId: `${inbox.id}:32665`,
      })
      expect(result?.messages.map((m) => m.body)).toEqual([
        'plain note',
        'Your Google verification code is 482913.',
      ])
    })
  })

  it('is null for an inbox outside the scope, a released one, and a non-UUID id', async () => {
    const a = await createOrgWithUser()
    const b = await createOrgWithUser()
    const scope = await scopeFor(a.org.id, a.user.id)
    const mine = await seedInbox(a.org.id, a.user.id)
    const released = await seedInbox(a.org.id, a.user.id, 'released')
    const theirs = await seedInbox(b.org.id, b.user.id)
    await msg(theirs, '32665', '2026-12-01T10:00:00Z')
    await msg(released, '32665', '2026-12-01T10:00:00Z')

    expect(await listPhoneMessages(scope, mine.id, NEWEST_FIRST)).toEqual({
      messages: [],
      hasMore: false,
      nextCursor: null,
    })
    expect(await listPhoneMessages(scope, theirs.id, NEWEST_FIRST)).toBeNull()
    expect(await listPhoneMessages(scope, released.id, NEWEST_FIRST)).toBeNull()
    expect(await listPhoneMessages(scope, 'not-a-uuid', NEWEST_FIRST)).toBeNull()
  })

  it('lists a pending inbox, since reads allow pending and active', async () => {
    const a = await createOrgWithUser()
    const scope = await scopeFor(a.org.id, a.user.id)
    const pending = await seedInbox(a.org.id, a.user.id, 'pending')
    expect(await listPhoneMessages(scope, pending.id, NEWEST_FIRST)).not.toBeNull()
  })
})

describe('getPhoneMessage', () => {
  it('returns one message in its inbox', async () => {
    const a = await createOrgWithUser()
    const inbox = await seedInbox(a.org.id, a.user.id)
    const scope = await scopeFor(a.org.id, a.user.id)
    const created = await msg(inbox, '32665', '2026-12-01T10:00:00Z', { body: 'hi' })

    const found = await getPhoneMessage(scope, inbox.id, created.id)
    expect(found).toMatchObject({ id: created.id, body: 'hi', phoneInboxId: inbox.id })
  })

  it('is null for another inbox, another organization, a deleted message and non-UUID ids', async () => {
    const a = await createOrgWithUser()
    const b = await createOrgWithUser()
    const inbox = await seedInbox(a.org.id, a.user.id)
    const other = await seedInbox(a.org.id, a.user.id)
    const theirs = await seedInbox(b.org.id, b.user.id)
    const scope = await scopeFor(a.org.id, a.user.id)
    const inOther = await msg(other, '32665', '2026-12-01T10:00:00Z')
    const inTheirs = await msg(theirs, '32665', '2026-12-01T10:00:00Z')
    const deleted = await msg(inbox, '32665', '2026-12-01T10:00:00Z', { deletedAt: new Date() })
    const live = await msg(inbox, '32665', '2026-12-01T11:00:00Z')

    // The id exists, but not in the inbox named in the URL.
    expect(await getPhoneMessage(scope, inbox.id, inOther.id)).toBeNull()
    expect(await getPhoneMessage(scope, theirs.id, inTheirs.id)).toBeNull()
    expect(await getPhoneMessage(scope, inbox.id, deleted.id)).toBeNull()
    expect(await getPhoneMessage(scope, inbox.id, 'nope')).toBeNull()
    expect(await getPhoneMessage(scope, 'nope', live.id)).toBeNull()
  })
})

describe('findLatestPhoneOtp', () => {
  const minutesAgo = (n: number) => new Date(Date.now() - n * 60_000)

  it('returns the newest message carrying a code inside the window', async () => {
    const a = await createOrgWithUser()
    const inbox = await seedInbox(a.org.id, a.user.id)
    const scope = await scopeFor(a.org.id, a.user.id)
    await msg(inbox, '32665', minutesAgo(8), { otp: '111111' })
    await msg(inbox, '32665', minutesAgo(3), { otp: '222222' })
    await msg(inbox, '32665', minutesAgo(1), { otp: null, body: 'no code here' })

    const result = await findLatestPhoneOtp(scope, inbox.id, { windowMinutes: 15 })
    expect(result).toMatchObject({ found: true, message: { extractedOtp: '222222' } })
  })

  it('tells a stale code from no code at all', async () => {
    const a = await createOrgWithUser()
    const stale = await seedInbox(a.org.id, a.user.id)
    const empty = await seedInbox(a.org.id, a.user.id)
    const scope = await scopeFor(a.org.id, a.user.id)
    await msg(stale, '32665', minutesAgo(60), { otp: '333333' })
    await msg(empty, '32665', minutesAgo(1), { otp: null })

    expect(await findLatestPhoneOtp(scope, stale.id, { windowMinutes: 15 })).toEqual({ found: false, stale: true })
    expect(await findLatestPhoneOtp(scope, empty.id, { windowMinutes: 15 })).toEqual({ found: false, stale: false })
  })

  it('filters by sender', async () => {
    const a = await createOrgWithUser()
    const inbox = await seedInbox(a.org.id, a.user.id)
    const scope = await scopeFor(a.org.id, a.user.id)
    await msg(inbox, 'GOOGLE', minutesAgo(5), { otp: '444444' })
    await msg(inbox, 'AMZN', minutesAgo(1), { otp: '555555' })

    const result = await findLatestPhoneOtp(scope, inbox.id, {
      search: { q: null, from: 'google', tags: [], categories: [] },
    })
    expect(result).toMatchObject({ found: true, message: { extractedOtp: '444444' } })
  })

  it('ignores a deleted message and defaults the window to 15 minutes', async () => {
    const a = await createOrgWithUser()
    const inbox = await seedInbox(a.org.id, a.user.id)
    const scope = await scopeFor(a.org.id, a.user.id)
    await msg(inbox, '32665', minutesAgo(1), { otp: '666666', deletedAt: new Date() })
    await msg(inbox, '32665', minutesAgo(20), { otp: '777777' })

    expect(await findLatestPhoneOtp(scope, inbox.id)).toEqual({ found: false, stale: true })
  })

  it('is null when the inbox is not visible', async () => {
    const a = await createOrgWithUser()
    const b = await createOrgWithUser()
    const theirs = await seedInbox(b.org.id, b.user.id)
    const scope = await scopeFor(a.org.id, a.user.id)
    await msg(theirs, '32665', minutesAgo(1), { otp: '888888' })

    expect(await findLatestPhoneOtp(scope, theirs.id)).toBeNull()
  })
})
