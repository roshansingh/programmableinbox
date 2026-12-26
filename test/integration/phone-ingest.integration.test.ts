import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CommercialProvider } from '@/lib/commercial/provider'
import { UNLIMITED } from '@/lib/commercial/plan-limits'
import type { IQuota, QuotaMetric, QuotaResult } from '@/lib/commercial/interfaces'
import { prisma } from '@/lib/db'
import { storeIncomingSms } from '@/lib/services/phone-ingest'
import type { ParsedInboundSms } from '@/lib/sms/webhook'
import { createOrgWithUser } from './helpers/auth'

const NUMBER = '+14155550100'

type Call = { op: 'consume' | 'refund' | 'increment'; metric: QuotaMetric; organizationId: string }

/** Records what the service asks of the quota; `allow` decides `consume`. */
function useQuota(
  allow = true,
  opts: { limits?: Partial<typeof UNLIMITED>; refundFails?: boolean } = {},
) {
  const calls: Call[] = []
  const result = (): QuotaResult => ({ allowed: allow, limit: allow ? null : 0, used: 0, resetsAt: null })
  const quota: IQuota = {
    consume: async (organizationId, metric) => {
      calls.push({ op: 'consume', metric, organizationId })
      return result()
    },
    refund: async (organizationId, metric) => {
      calls.push({ op: 'refund', metric, organizationId })
      if (opts.refundFails) throw new Error('refund failed: redis/db unreachable')
    },
    increment: async (organizationId, metric) => {
      calls.push({ op: 'increment', metric, organizationId })
    },
    peek: async () => result(),
    peekMany: async () => new Map(),
  }
  CommercialProvider.configure(
    {
      resolve: async () => ({
        planCode: 'test',
        planName: 'Test',
        limits: { ...UNLIMITED, ...opts.limits },
        periodStart: null,
        periodEnd: null,
      }),
    },
    quota,
    CommercialProvider.metering,
  )
  return calls
}

function sms(over: Partial<ParsedInboundSms> = {}): ParsedInboundSms {
  return {
    externalId: 'SM' + 'a'.repeat(32),
    from: '+14155550199',
    to: NUMBER,
    body: 'Your code is 123456',
    mediaCount: 0,
    ...over,
  }
}

async function seedInbox(
  status: 'pending' | 'active' | 'released' | 'failed' = 'active',
  phoneNumber = NUMBER,
) {
  const a = await createOrgWithUser()
  const inbox = await prisma.phoneInbox.create({
    data: { organizationId: a.org.id, userId: a.user.id, phoneNumber, countryCode: 'US', status },
  })
  return { inbox, org: a.org }
}

afterEach(() => {
  vi.restoreAllMocks()
  CommercialProvider.reset()
})
beforeEach(() => useQuota())

describe('storeIncomingSms', () => {
  it('stores the message against the active inbox for the number it was sent to', async () => {
    const { inbox, org } = await seedInbox()

    expect((await storeIncomingSms(sms({ mediaCount: 2 }))).outcome).toBe('stored')

    const rows = await prisma.phoneMessage.findMany()
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      phoneInboxId: inbox.id,
      organizationId: org.id,
      from: '+14155550199',
      to: NUMBER,
      body: 'Your code is 123456',
      mediaCount: 2,
      externalId: 'SM' + 'a'.repeat(32),
      // Found by the regex at ingest, on every plan (#146).
      extractedOtp: '123456',
    })
  })

  it('threads by inbox and counterparty', async () => {
    const { inbox } = await seedInbox()

    await storeIncomingSms(sms({ externalId: 'SM1', from: '32665' }))
    await storeIncomingSms(sms({ externalId: 'SM2', from: '32665' }))
    await storeIncomingSms(sms({ externalId: 'SM3', from: '+14155550188' }))

    const byId = Object.fromEntries((await prisma.phoneMessage.findMany()).map((m) => [m.externalId, m.threadId]))
    expect(byId.SM1).toBe(`${inbox.id}:32665`)
    expect(byId.SM2).toBe(byId.SM1)
    expect(byId.SM3).toBe(`${inbox.id}:+14155550188`)
  })

  it('consumes one sms.received unit for the owning organization, before storing', async () => {
    const calls = useQuota()
    const { org } = await seedInbox()

    await storeIncomingSms(sms())

    expect(calls).toEqual([{ op: 'consume', metric: 'sms.received', organizationId: org.id }])
  })

  it('stores one row and spends no quota when Twilio re-sends an already-stored MessageSid', async () => {
    const calls = useQuota()
    const { org } = await seedInbox()

    expect((await storeIncomingSms(sms())).outcome).toBe('stored')
    expect((await storeIncomingSms(sms())).outcome).toBe('duplicate')

    expect(await prisma.phoneMessage.count()).toBe(1)
    // Consuming first and refunding after would hold a unit while the retry is in
    // flight, so a different message arriving at the cap would be dropped for good.
    expect(calls.filter((c) => c.op === 'consume')).toEqual([
      { op: 'consume', metric: 'sms.received', organizationId: org.id },
    ])
    expect(calls.filter((c) => c.op === 'refund')).toEqual([])
  })

  it('gives the unit back when a concurrent delivery of the same MessageSid wins the insert', async () => {
    const calls = useQuota()
    const { org } = await seedInbox()
    await storeIncomingSms(sms())
    calls.length = 0
    // Both deliveries passed the existence check before either inserted.
    vi.spyOn(prisma.phoneMessage, 'findUnique').mockResolvedValueOnce(null)

    expect((await storeIncomingSms(sms())).outcome).toBe('duplicate')

    expect(calls.filter((c) => c.op === 'refund')).toEqual([
      { op: 'refund', metric: 'sms.received', organizationId: org.id },
    ])
  })

  it('drops over-quota messages, counts the drop, and stores nothing', async () => {
    const calls = useQuota(false)
    const { org } = await seedInbox()

    expect((await storeIncomingSms(sms())).outcome).toBe('dropped')

    expect(await prisma.phoneMessage.count()).toBe(0)
    expect(calls).toEqual([
      { op: 'consume', metric: 'sms.received', organizationId: org.id },
      { op: 'increment', metric: 'sms.dropped', organizationId: org.id },
    ])
  })

  it.each(['pending', 'released', 'failed'] as const)(
    'ignores a message to a number whose inbox is %s, without touching quota',
    async (status) => {
      const calls = useQuota()
      await seedInbox(status)

      expect((await storeIncomingSms(sms())).outcome).toBe('no-inbox')

      expect(await prisma.phoneMessage.count()).toBe(0)
      expect(calls).toEqual([])
    },
  )

  it('ignores a message to a number nobody holds', async () => {
    expect((await storeIncomingSms(sms({ to: '+14155550177' }))).outcome).toBe('no-inbox')
  })

  it('delivers to the current holder after a number changes hands', async () => {
    const first = await seedInbox('active')
    await prisma.phoneInbox.update({ where: { id: first.inbox.id }, data: { status: 'released' } })
    const second = await seedInbox('active')

    await storeIncomingSms(sms())

    const [row] = await prisma.phoneMessage.findMany()
    expect(row.phoneInboxId).toBe(second.inbox.id)
    expect(row.organizationId).toBe(second.org.id)
  })

  // A cancelled subscription resolves to Free, but the number stays active at
  // Twilio. Free has no SMS limit key (which means "unlimited"), so the plan's
  // feature flag is what has to stop the traffic.
  it('drops everything for an organization whose plan has no phone inboxes, without consuming quota', async () => {
    const calls = useQuota(true, { limits: { phoneInboxesEnabled: false } })
    const { org } = await seedInbox()

    expect((await storeIncomingSms(sms())).outcome).toBe('dropped')

    expect(await prisma.phoneMessage.count()).toBe(0)
    expect(calls).toEqual([{ op: 'increment', metric: 'sms.dropped', organizationId: org.id }])
  })

  // Twilio's MessageSid is globally unique and signatures never expire, so a
  // re-sent or replayed delivery can arrive after the number changed hands.
  it('does not store a re-sent MessageSid in the next holder of the number', async () => {
    const first = await seedInbox('active')
    await storeIncomingSms(sms())
    await prisma.phoneInbox.update({ where: { id: first.inbox.id }, data: { status: 'released' } })
    const second = await seedInbox('active')

    expect((await storeIncomingSms(sms())).outcome).toBe('duplicate')

    expect(await prisma.phoneMessage.count({ where: { phoneInboxId: second.inbox.id } })).toBe(0)
  })

  // At the cap, Twilio's retry of a message we already stored is refused by
  // `consume`. Reporting it as dropped would inflate the "lost" number with a
  // message the organization has.
  it('reports a re-sent, already-stored message as a duplicate even when quota is exhausted', async () => {
    await seedInbox()
    useQuota(true)
    await storeIncomingSms(sms())
    const calls = useQuota(false)

    expect((await storeIncomingSms(sms())).outcome).toBe('duplicate')

    expect(calls.filter((c) => c.op === 'increment')).toEqual([])
  })

  it('rethrows the storage error, not a refund error, when both fail', async () => {
    useQuota(true, { refundFails: true })
    await seedInbox()

    await expect(storeIncomingSms(sms({ body: 'a\u0000b' }))).rejects.toThrow(/0x00|invalid byte|null/i)
  })

  it('gives the unit back and rethrows when the insert fails for any other reason', async () => {
    const calls = useQuota()
    await seedInbox()

    // A `from` longer than a text column can hold is not the failure here; a
    // NUL byte that slipped past parsing is, and Postgres refuses it.
    await expect(storeIncomingSms(sms({ body: 'a\u0000b' }))).rejects.toThrow()

    expect(calls.map((c) => c.op)).toEqual(['consume', 'refund'])
    expect(await prisma.phoneMessage.count()).toBe(0)
  })

  it('stores an emoji body, an empty body, and a 4000-character body', async () => {
    await seedInbox()

    await storeIncomingSms(sms({ externalId: 'SM1', body: '🔐 code 123456 🔐' }))
    await storeIncomingSms(sms({ externalId: 'SM2', body: '', mediaCount: 1 }))
    await storeIncomingSms(sms({ externalId: 'SM3', body: 'x'.repeat(4000) }))

    expect(await prisma.phoneMessage.count()).toBe(3)
  })

  describe('deterministic enrichment fields (#146)', () => {
    it('stores the regex code and an empty link list for a plain code text', async () => {
      await seedInbox()

      await storeIncomingSms(sms({ body: 'Your Google verification code is 482913. Do not share it.' }))

      const row = await prisma.phoneMessage.findFirstOrThrow()
      expect(row.extractedOtp).toBe('482913')
      expect(row.metadata).toEqual({ links: [], timestamps: [] })
      expect(row.categories).toEqual([])
      expect(row.enrichedAt).toBeNull()
    })

    // lib/email/extract-otp.ts is shared with email and is not changed for SMS. It
    // does not match a hyphen-prefixed code, so this shape reaches the LLM fallback,
    // where it is stored only if the model tags it Security and acceptLlmOtp agrees.
    it('does not regex-match a hyphen-prefixed code, leaving it for the LLM fallback', async () => {
      await seedInbox()

      await storeIncomingSms(sms({ body: 'G-482913 is your Google verification code.' }))

      expect((await prisma.phoneMessage.findFirstOrThrow()).extractedOtp).toBeNull()
    })

    it('leaves a bare number with no keyword for the LLM fallback', async () => {
      await seedInbox()

      await storeIncomingSms(sms({ body: '482913' }))

      expect((await prisma.phoneMessage.findFirstOrThrow()).extractedOtp).toBeNull()
    })

    it('stores the links in the text, classified', async () => {
      await seedInbox()

      await storeIncomingSms(sms({ body: 'Confirm your account: https://example.com/verify?token=abc' }))

      const row = await prisma.phoneMessage.findFirstOrThrow()
      const metadata = row.metadata as { links: Array<{ url: string; ctaConfidence: string }>; timestamps: string[] }
      expect(metadata.links.map((l) => l.url)).toEqual(['https://example.com/verify?token=abc'])
      expect(['high', 'low']).toContain(metadata.links[0].ctaConfidence)
    })

    it('stores an empty-body MMS with no code and no links', async () => {
      await seedInbox()

      await storeIncomingSms(sms({ body: '', mediaCount: 2 }))

      const row = await prisma.phoneMessage.findFirstOrThrow()
      expect(row.extractedOtp).toBeNull()
      expect(row.metadata).toEqual({ links: [], timestamps: [] })
    })
  })

  describe('result shape (#146)', () => {
    it('returns the new message id and asks for enrichment', async () => {
      await seedInbox()

      const result = await storeIncomingSms(sms())

      const row = await prisma.phoneMessage.findFirstOrThrow()
      expect(result).toEqual({ outcome: 'stored', messageId: row.id, needsEnrichment: true })
    })

    it('returns the existing id for a duplicate, and asks again only while it is unenriched', async () => {
      await seedInbox()
      await storeIncomingSms(sms())
      const row = await prisma.phoneMessage.findFirstOrThrow()

      expect(await storeIncomingSms(sms())).toEqual({
        outcome: 'duplicate',
        messageId: row.id,
        needsEnrichment: true,
      })

      await prisma.phoneMessage.update({ where: { id: row.id }, data: { enrichedAt: new Date() } })
      expect(await storeIncomingSms(sms())).toEqual({
        outcome: 'duplicate',
        messageId: row.id,
        needsEnrichment: false,
      })
    })

    it('returns the winner id when a concurrent delivery wins the insert', async () => {
      await seedInbox()
      await storeIncomingSms(sms())
      const row = await prisma.phoneMessage.findFirstOrThrow()
      vi.spyOn(prisma.phoneMessage, 'findUnique').mockResolvedValueOnce(null)

      expect(await storeIncomingSms(sms())).toEqual({
        outcome: 'duplicate',
        messageId: row.id,
        needsEnrichment: true,
      })
    })

    it('has no message id for a dropped text or an unknown number', async () => {
      await seedInbox()
      useQuota(false)
      expect(await storeIncomingSms(sms())).toEqual({ outcome: 'dropped', messageId: null, needsEnrichment: false })

      expect(await storeIncomingSms(sms({ to: '+14155550177' }))).toEqual({
        outcome: 'no-inbox',
        messageId: null,
        needsEnrichment: false,
      })
    })
  })
})
