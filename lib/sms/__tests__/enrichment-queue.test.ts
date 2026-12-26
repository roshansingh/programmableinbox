import { describe, it, expect, beforeEach, vi } from 'vitest'

const mockQueueAdd = vi.fn().mockResolvedValue(undefined)
const mockQueueClose = vi.fn().mockResolvedValue(undefined)
const MockQueue = vi.fn().mockImplementation(function (this: Record<string, unknown>, name: string, opts: unknown) {
  this.name = name
  this.opts = opts
  this.add = mockQueueAdd
  this.close = mockQueueClose
})
vi.mock('bullmq', () => ({ Queue: MockQueue }))

const mockRedisQuit = vi.fn().mockResolvedValue(undefined)
vi.mock('ioredis', () => ({
  Redis: vi.fn().mockImplementation(function (this: Record<string, unknown>) {
    this.quit = mockRedisQuit
  }),
}))

vi.mock('@/lib/config', () => ({
  config: {
    webhooks: { maxAttempts: 4, concurrencyPerInbox: 5 },
    redis: { url: 'redis://localhost:6379' },
  },
}))
vi.mock('@/lib/redis/connection', () => ({ buildRedisOptions: () => ({ host: 'localhost' }) }))

async function freshImport() {
  vi.resetModules()
  return import('../enrichment-queue')
}

describe('SMS enrichment queue (#146)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('uses its own queue name, distinct from the email queue', async () => {
    const { SMS_ENRICHMENT_QUEUE_NAME } = await freshImport()
    expect(SMS_ENRICHMENT_QUEUE_NAME).toBe('sms-enrichment-jobs')
  })

  it('adds a job keyed by the message id, with the shared retry settings and no lingering job ids', async () => {
    const { enqueueSmsEnrichment } = await freshImport()
    await enqueueSmsEnrichment('m1')

    expect(MockQueue.mock.calls[0][0]).toBe('sms-enrichment-jobs')
    expect(mockQueueAdd).toHaveBeenCalledWith(
      'sms-enrichment',
      { phoneMessageId: 'm1' },
      {
        jobId: 'm1',
        attempts: 4,
        backoff: { type: 'exponential', delay: 1000 },
        removeOnComplete: true,
        removeOnFail: true,
      },
    )
  })

  it('produces over its own fail-fast connection, not the shared one that retries forever', async () => {
    const { enqueueSmsEnrichment } = await freshImport()
    await enqueueSmsEnrichment('m1')

    const { connection } = MockQueue.mock.calls[0][1]
    expect(connection).toMatchObject({ host: 'localhost', enableOfflineQueue: false, maxRetriesPerRequest: 1 })
    expect(connection.quit).toBeUndefined()
  })

  it('reuses one queue across calls', async () => {
    const { enqueueSmsEnrichment } = await freshImport()
    await enqueueSmsEnrichment('m1')
    await enqueueSmsEnrichment('m2')
    expect(MockQueue).toHaveBeenCalledTimes(1)
  })

  it('closes the queue it opened', async () => {
    const { enqueueSmsEnrichment, closeSmsEnrichmentQueue } = await freshImport()
    await enqueueSmsEnrichment('m1')
    await closeSmsEnrichmentQueue()
    expect(mockQueueClose).toHaveBeenCalledTimes(1)
  })
})
