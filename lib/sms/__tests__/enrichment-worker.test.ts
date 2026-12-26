import { describe, it, expect, beforeEach, vi } from 'vitest'
import type { Job } from 'bullmq'

const mockFindUnique = vi.fn()
const mockUpdate = vi.fn()
const mockEnrich = vi.fn()
const mockLogger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() }

vi.mock('bullmq', () => ({ Worker: vi.fn(), Job: vi.fn() }))
vi.mock('ioredis', () => ({ Redis: vi.fn() }))
vi.mock('@/lib/db', () => ({ prisma: { phoneMessage: { findUnique: mockFindUnique, update: mockUpdate } } }))
vi.mock('@/lib/logger', () => ({ default: mockLogger }))
vi.mock('@/lib/llm/enrichment', () => ({ enrichPhoneMessage: mockEnrich }))
vi.mock('@/lib/config', () => ({
  config: { webhooks: { maxAttempts: 4, concurrencyPerInbox: 5 }, redis: { url: 'redis://x' } },
}))
vi.mock('@/lib/redis/connection', () => ({ buildRedisOptions: () => ({}) }))

function job(attemptsMade = 0, attempts = 4): Job<{ phoneMessageId: string }> {
  return { id: 'm1', data: { phoneMessageId: 'm1' }, attemptsMade, opts: { attempts } } as unknown as Job<{
    phoneMessageId: string
  }>
}

describe('processSmsEnrichmentJob (#146)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockFindUnique.mockResolvedValue({ id: 'm1', enrichedAt: null, deletedAt: null })
    mockEnrich.mockResolvedValue(true)
    mockUpdate.mockResolvedValue(undefined)
  })

  it.each([
    ['missing', null],
    ['soft-deleted', { id: 'm1', enrichedAt: null, deletedAt: new Date() }],
    ['already enriched', { id: 'm1', enrichedAt: new Date(), deletedAt: null }],
  ])('skips a %s message without enriching', async (_label, row) => {
    mockFindUnique.mockResolvedValue(row)
    const { processSmsEnrichmentJob } = await import('../enrichment-worker')

    await expect(processSmsEnrichmentJob(job())).resolves.toBeUndefined()
    expect(mockEnrich).not.toHaveBeenCalled()
    expect(mockUpdate).not.toHaveBeenCalled()
  })

  it('marks enrichedAt when enrichment settles', async () => {
    const { processSmsEnrichmentJob } = await import('../enrichment-worker')
    await processSmsEnrichmentJob(job())

    expect(mockEnrich).toHaveBeenCalledWith('m1')
    expect(mockUpdate).toHaveBeenCalledWith({ where: { id: 'm1' }, data: { enrichedAt: expect.any(Date) } })
  })

  it('throws, so BullMQ retries, when enrichment did not settle', async () => {
    mockEnrich.mockResolvedValue(false)
    const { processSmsEnrichmentJob } = await import('../enrichment-worker')

    await expect(processSmsEnrichmentJob(job())).rejects.toThrow(/did not settle/)
    expect(mockUpdate).not.toHaveBeenCalled()
    expect(mockLogger.error).not.toHaveBeenCalled()
  })

  it('logs at error on the final failed attempt, and writes nothing else', async () => {
    mockEnrich.mockResolvedValue(false)
    const { processSmsEnrichmentJob } = await import('../enrichment-worker')

    await expect(processSmsEnrichmentJob(job(3, 4))).rejects.toThrow()
    expect(mockLogger.error).toHaveBeenCalledTimes(1)
    expect(mockUpdate).not.toHaveBeenCalled()
  })
})
