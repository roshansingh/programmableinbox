import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { LlmEnrichmentResult, CandidateLink, EnrichOptions } from '../types'
import { UNLIMITED } from '@/lib/commercial/plan-limits'

const mockEnrich = vi.fn<
  (
    subject: string,
    bodyText: string,
    candidateLinks: CandidateLink[],
    options?: EnrichOptions,
  ) => Promise<LlmEnrichmentResult>
>()
const mockLogger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() }
const mockGetProvider = vi.fn()
const mockResolve = vi.fn()
const mockConsume = vi.fn()
const mockRefund = vi.fn()
const mockFindUnique = vi.fn()
const mockUpdate = vi.fn()
const mockUpdateMany = vi.fn()
const mockTransaction = vi.fn()
const mockSetAttribute = vi.fn()

function planWithEnrichment(enabled: boolean) {
  return {
    planCode: enabled ? 'self_hosted' : 'free',
    planName: enabled ? 'Self-hosted' : 'Free',
    limits: { ...UNLIMITED, llmEnrichment: enabled },
    periodStart: null,
    periodEnd: null,
  }
}

vi.mock('../factory', () => ({ getProvider: mockGetProvider }))
vi.mock('@/lib/logger', () => ({ default: mockLogger }))
vi.mock('@/lib/commercial/provider', () => ({
  CommercialProvider: {
    plans: { resolve: mockResolve },
    quota: { consume: mockConsume, refund: mockRefund, peek: vi.fn(), increment: vi.fn() },
  },
}))
vi.mock('@/lib/db', () => ({
  prisma: {
    phoneMessage: { findUnique: mockFindUnique, update: mockUpdate, updateMany: mockUpdateMany },
    $transaction: mockTransaction,
  },
}))
vi.mock('@opentelemetry/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@opentelemetry/api')>()
  return {
    ...actual,
    trace: {
      ...actual.trace,
      getTracer: () => ({
        startActiveSpan: (_name: string, fn: (span: unknown) => unknown) =>
          fn({ setAttribute: mockSetAttribute, setStatus: vi.fn(), recordException: vi.fn(), end: vi.fn() }),
      }),
    },
  }
})

const LLM_RESULT: LlmEnrichmentResult = {
  categories: ['Security'],
  ctaJudgments: [],
  timestamps: [],
  otp: null,
  otpEvidence: null,
}

const SENTENCE = 'G-482913 is your Google verification code.'

/** A stored PhoneMessage row as findUnique returns it, post-ingestion. */
function baseMessage(overrides: Record<string, unknown> = {}) {
  return {
    id: 'pm-1',
    body: SENTENCE,
    extractedOtp: null,
    categories: [],
    metadata: { links: [], timestamps: [] },
    organizationId: 'org-1',
    deletedAt: null,
    ...overrides,
  }
}

const otpResult = (
  otp: string | null,
  otpEvidence: string | null = null,
  categories: LlmEnrichmentResult['categories'] = ['Security'],
): LlmEnrichmentResult => ({ ...LLM_RESULT, categories, otp, otpEvidence })

describe('enrichPhoneMessage (#146)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockGetProvider.mockReturnValue({ enrich: mockEnrich })
    mockResolve.mockResolvedValue(planWithEnrichment(true))
    mockConsume.mockResolvedValue({ allowed: true, limit: null, used: 0, resetsAt: null })
    mockFindUnique.mockResolvedValue(baseMessage())
    mockEnrich.mockResolvedValue(LLM_RESULT)
    mockUpdate.mockResolvedValue(undefined)
    mockUpdateMany.mockResolvedValue({ count: 1 })
    mockTransaction.mockImplementation((ops: Array<Promise<unknown>>) => Promise.all(ops))
  })

  it('settles without calling the provider when none is configured', async () => {
    mockGetProvider.mockReturnValue(null)
    const { enrichPhoneMessage } = await import('../enrichment')

    await expect(enrichPhoneMessage('pm-1')).resolves.toBe(true)
    expect(mockEnrich).not.toHaveBeenCalled()
  })

  it('settles without consuming quota when the plan has no LLM enrichment', async () => {
    mockResolve.mockResolvedValue(planWithEnrichment(false))
    const { enrichPhoneMessage } = await import('../enrichment')

    await expect(enrichPhoneMessage('pm-1')).resolves.toBe(true)
    expect(mockConsume).not.toHaveBeenCalled()
    expect(mockEnrich).not.toHaveBeenCalled()
  })

  it('settles without consuming anything when the message already has categories', async () => {
    mockFindUnique.mockResolvedValue(baseMessage({ categories: ['Security'] }))
    const { enrichPhoneMessage } = await import('../enrichment')

    await expect(enrichPhoneMessage('pm-1')).resolves.toBe(true)
    expect(mockConsume).not.toHaveBeenCalled()
    expect(mockEnrich).not.toHaveBeenCalled()
  })

  it('settles when the enrichment quota is exhausted', async () => {
    mockConsume.mockResolvedValue({ allowed: false, limit: 10, used: 10, resetsAt: null })
    const { enrichPhoneMessage } = await import('../enrichment')

    await expect(enrichPhoneMessage('pm-1')).resolves.toBe(true)
    expect(mockEnrich).not.toHaveBeenCalled()
  })

  it('settles a soft-deleted message without any work', async () => {
    mockFindUnique.mockResolvedValue(baseMessage({ deletedAt: new Date() }))
    const { enrichPhoneMessage } = await import('../enrichment')

    await expect(enrichPhoneMessage('pm-1')).resolves.toBe(true)
    expect(mockConsume).not.toHaveBeenCalled()
    expect(mockEnrich).not.toHaveBeenCalled()
  })

  it('settles a missing message', async () => {
    mockFindUnique.mockResolvedValue(null)
    const { enrichPhoneMessage } = await import('../enrichment')

    await expect(enrichPhoneMessage('pm-1')).resolves.toBe(true)
    expect(mockEnrich).not.toHaveBeenCalled()
  })

  it('makes no provider call and consumes no quota for an empty body (MMS), and settles', async () => {
    mockFindUnique.mockResolvedValue(baseMessage({ body: '' }))
    const { enrichPhoneMessage } = await import('../enrichment')

    await expect(enrichPhoneMessage('pm-1')).resolves.toBe(true)
    expect(mockEnrich).not.toHaveBeenCalled()
    expect(mockConsume).not.toHaveBeenCalled()
  })

  it('sends an empty subject, the sms channel and the body, and writes categories and metadata to the phone row', async () => {
    mockFindUnique.mockResolvedValue(baseMessage({ extractedOtp: '482913' }))
    mockEnrich.mockResolvedValue({ ...LLM_RESULT, timestamps: ['tomorrow 9am'] })
    const { enrichPhoneMessage } = await import('../enrichment')

    await expect(enrichPhoneMessage('pm-1')).resolves.toBe(true)

    expect(mockEnrich).toHaveBeenCalledWith('', SENTENCE, [], { extractOtp: false, channel: 'sms' })
    expect(mockUpdate).toHaveBeenCalledWith({
      where: { id: 'pm-1' },
      data: { categories: ['Security'], metadata: { links: [], timestamps: ['tomorrow 9am'] } },
    })
  })

  it('tags the span with the channel', async () => {
    const { enrichPhoneMessage } = await import('../enrichment')
    await enrichPhoneMessage('pm-1')

    expect(mockSetAttribute).toHaveBeenCalledWith('programmableinbox.channel', 'sms')
  })

  it('refunds the quota and reports a transient failure when the provider returns no categories', async () => {
    mockEnrich.mockResolvedValue({ ...LLM_RESULT, categories: [] })
    const { enrichPhoneMessage } = await import('../enrichment')

    await expect(enrichPhoneMessage('pm-1')).resolves.toBe(false)
    expect(mockRefund).toHaveBeenCalledWith('org-1', 'llm.enrichments', 1, expect.anything())
    expect(mockUpdate).not.toHaveBeenCalled()
  })

  it('refunds the quota and reports a transient failure when the provider throws', async () => {
    mockEnrich.mockRejectedValue(new Error('boom'))
    const { enrichPhoneMessage } = await import('../enrichment')

    await expect(enrichPhoneMessage('pm-1')).resolves.toBe(false)
    expect(mockRefund).toHaveBeenCalledTimes(1)
  })

  it('sends a low-confidence candidate link without its query string or fragment', async () => {
    mockFindUnique.mockResolvedValue(
      baseMessage({
        metadata: {
          links: [{ url: 'https://x.example/a?token=SECRET#f', label: 'Open', isCta: false, ctaConfidence: 'low' }],
          timestamps: [],
        },
      }),
    )
    const { enrichPhoneMessage } = await import('../enrichment')
    await enrichPhoneMessage('pm-1')

    const [, , candidateLinks] = mockEnrich.mock.calls[0]
    expect(candidateLinks).toEqual([{ url: 'https://x.example/a', label: 'Open' }])
  })

  it('does not send a link token in the message text itself to the provider', async () => {
    mockFindUnique.mockResolvedValue(
      baseMessage({ body: 'Sign in: https://x.example/magic?token=SECRET&u=1#frag then ok' }),
    )
    const { enrichPhoneMessage } = await import('../enrichment')
    await enrichPhoneMessage('pm-1')

    const [, bodyText] = mockEnrich.mock.calls[0]
    expect(bodyText).toBe('Sign in: https://x.example/magic then ok')
    expect(bodyText).not.toContain('SECRET')
  })

  it.each([
    ["token='SECRET'", "Open https://x.example/magic?token='SECRET' now", "Open https://x.example/magic' now"],
    ['token="SECRET"', 'Open "https://x.example/magic?token="SECRET"" now', 'Open "https://x.example/magic"" now'],
    ['a sentence-ending dot', 'Go to https://x.example/a?t=SECRET.', 'Go to https://x.example/a.'],
    ['a closing parenthesis', '(see https://x.example/a?t=SECRET)', '(see https://x.example/a)'],
  ])('leaves no URL secret in the text sent to the provider: %s', async (_label, body, expected) => {
    mockFindUnique.mockResolvedValue(baseMessage({ body }))
    const { enrichPhoneMessage } = await import('../enrichment')
    await enrichPhoneMessage('pm-1')

    const [, bodyText] = mockEnrich.mock.calls[0]
    expect(bodyText).toBe(expected)
    expect(bodyText).not.toContain('SECRET')
  })

  it.each([
    ['credentials before a bracketed IPv6 host', 'Go https://alice:SECRET@[2001:db8::1] now'],
    ['an unparseable URL carrying credentials and a token', 'Go https://bob:SECRET@exa%zz?t=SECRET'],
    ['an invalid port', 'Go https://u:SECRET@host:99999999/p?t=SECRET end'],
  ])('never forwards credentials or a token when a URL does not parse: %s', async (_label, body) => {
    mockFindUnique.mockResolvedValue(baseMessage({ body }))
    const { enrichPhoneMessage } = await import('../enrichment')
    await enrichPhoneMessage('pm-1')

    expect(mockEnrich.mock.calls[0][1]).not.toContain('SECRET')
  })

  describe('one-time code guardrails', () => {
    it('does not ask for a code when the regex already found one', async () => {
      mockFindUnique.mockResolvedValue(baseMessage({ extractedOtp: '482913' }))
      const { enrichPhoneMessage } = await import('../enrichment')
      await enrichPhoneMessage('pm-1')

      expect(mockEnrich.mock.calls[0][3]).toMatchObject({ extractOtp: false })
    })

    it('asks for a code when the regex found none, and stores it with Security and good evidence', async () => {
      mockEnrich.mockResolvedValue(otpResult('482913', SENTENCE))
      const { enrichPhoneMessage } = await import('../enrichment')

      await expect(enrichPhoneMessage('pm-1')).resolves.toBe(true)

      expect(mockEnrich.mock.calls[0][3]).toMatchObject({ extractOtp: true })
      expect(mockTransaction).toHaveBeenCalledTimes(1)
      expect(mockUpdateMany).toHaveBeenCalledWith({
        where: { id: 'pm-1', extractedOtp: null },
        data: { extractedOtp: '482913' },
      })
    })

    it('does not store the same answer when Security is not among the categories', async () => {
      mockEnrich.mockResolvedValue(otpResult('482913', SENTENCE, ['Promotions']))
      const { enrichPhoneMessage } = await import('../enrichment')

      await expect(enrichPhoneMessage('pm-1')).resolves.toBe(true)
      expect(mockUpdateMany).not.toHaveBeenCalled()
      expect(mockUpdate).toHaveBeenCalledTimes(1)
    })

    it('stores nothing and still settles when the model answers without a code', async () => {
      const { enrichPhoneMessage } = await import('../enrichment')

      await expect(enrichPhoneMessage('pm-1')).resolves.toBe(true)
      expect(mockUpdateMany).not.toHaveBeenCalled()
    })

    it('rejects a code whose evidence is not in the text the model was shown', async () => {
      mockEnrich.mockResolvedValue(otpResult('482913', 'Your promo code is 482913, save 20% today'))
      const { enrichPhoneMessage } = await import('../enrichment')

      await expect(enrichPhoneMessage('pm-1')).resolves.toBe(true)
      expect(mockUpdateMany).not.toHaveBeenCalled()
    })
  })
})
