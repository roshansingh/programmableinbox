import { describe, it, expect, beforeEach, vi } from 'vitest'

const state = { async: true }
const mockEnqueue = vi.fn()
const mockEnrich = vi.fn()
const mockUpdate = vi.fn()
const mockLogger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() }
let afterCallback: (() => Promise<void>) | null = null
const mockAfter = vi.fn((cb: () => Promise<void>) => {
  afterCallback = cb
})

vi.mock('next/server', () => ({ after: mockAfter }))
vi.mock('@/lib/config', () => ({
  config: {
    get webhooks() {
      return { asyncProcessingEnabled: state.async }
    },
  },
}))
vi.mock('@/lib/sms/enrichment-queue', () => ({ enqueueSmsEnrichment: mockEnqueue }))
vi.mock('@/lib/llm/enrichment', () => ({ enrichPhoneMessage: mockEnrich }))
vi.mock('@/lib/db', () => ({ prisma: { phoneMessage: { update: mockUpdate } } }))
vi.mock('@/lib/logger', () => ({ default: mockLogger }))

describe('scheduleSmsEnrichment (#146)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    afterCallback = null
    state.async = true
    mockEnqueue.mockResolvedValue(undefined)
    mockEnrich.mockResolvedValue(true)
    mockUpdate.mockResolvedValue(undefined)
  })

  describe('with async processing on', () => {
    it('enqueues once and does not enrich inline', async () => {
      const { scheduleSmsEnrichment } = await import('../schedule-enrichment')
      await scheduleSmsEnrichment('m1')

      expect(mockEnqueue).toHaveBeenCalledExactlyOnceWith('m1')
      expect(mockEnrich).not.toHaveBeenCalled()
      expect(mockAfter).not.toHaveBeenCalled()
    })

    it('gives up on an enqueue that never settles (Redis down), so the webhook can still answer', async () => {
      vi.useFakeTimers()
      try {
        mockEnqueue.mockReturnValue(new Promise(() => {}))
        const { scheduleSmsEnrichment } = await import('../schedule-enrichment')

        const done = scheduleSmsEnrichment('m1')
        await vi.advanceTimersByTimeAsync(5_000)

        await expect(done).resolves.toBeUndefined()
        expect(mockLogger.error).toHaveBeenCalledTimes(1)
      } finally {
        vi.useRealTimers()
      }
    })

    it('swallows and logs a failed enqueue at error', async () => {
      mockEnqueue.mockRejectedValue(new Error('redis down'))
      const { scheduleSmsEnrichment } = await import('../schedule-enrichment')

      await expect(scheduleSmsEnrichment('m1')).resolves.toBeUndefined()
      expect(mockLogger.error).toHaveBeenCalledTimes(1)
    })
  })

  describe('with async processing off', () => {
    beforeEach(() => {
      state.async = false
    })

    it('runs nothing before the response, only registers an after() callback', async () => {
      const { scheduleSmsEnrichment } = await import('../schedule-enrichment')
      await scheduleSmsEnrichment('m1')

      expect(mockAfter).toHaveBeenCalledTimes(1)
      expect(mockEnrich).not.toHaveBeenCalled()
      expect(mockEnqueue).not.toHaveBeenCalled()
    })

    it('enriches and marks enrichedAt when the callback runs and enrichment settles', async () => {
      const { scheduleSmsEnrichment } = await import('../schedule-enrichment')
      await scheduleSmsEnrichment('m1')
      await afterCallback!()

      expect(mockEnrich).toHaveBeenCalledWith('m1')
      expect(mockUpdate).toHaveBeenCalledWith({ where: { id: 'm1' }, data: { enrichedAt: expect.any(Date) } })
    })

    it('leaves enrichedAt unset when enrichment did not settle', async () => {
      mockEnrich.mockResolvedValue(false)
      const { scheduleSmsEnrichment } = await import('../schedule-enrichment')
      await scheduleSmsEnrichment('m1')
      await afterCallback!()

      expect(mockUpdate).not.toHaveBeenCalled()
    })

    it('logs, never throws, when the callback fails', async () => {
      mockEnrich.mockRejectedValue(new Error('boom'))
      const { scheduleSmsEnrichment } = await import('../schedule-enrichment')
      await scheduleSmsEnrichment('m1')

      await expect(afterCallback!()).resolves.toBeUndefined()
      expect(mockLogger.error).toHaveBeenCalledTimes(1)
    })

    it('swallows a failure to register the callback', async () => {
      mockAfter.mockImplementationOnce(() => {
        throw new Error('outside a request scope')
      })
      const { scheduleSmsEnrichment } = await import('../schedule-enrichment')

      await expect(scheduleSmsEnrichment('m1')).resolves.toBeUndefined()
      expect(mockLogger.error).toHaveBeenCalledTimes(1)
    })
  })
})
