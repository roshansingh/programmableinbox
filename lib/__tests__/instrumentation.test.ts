import { describe, it, expect, beforeEach, vi } from 'vitest'

const startEmail = vi.fn().mockResolvedValue(undefined)
const startSms = vi.fn().mockResolvedValue(undefined)
const state = { async: true, sms: true }

vi.mock('@/lib/config', () => ({
  config: {
    get webhooks() {
      return { asyncProcessingEnabled: state.async }
    },
    get sms() {
      return { enabled: state.sms }
    },
  },
}))
vi.mock('@/lib/webhooks/worker', () => ({ startEmailWebhookWorker: startEmail }))
vi.mock('@/lib/sms/enrichment-worker', () => ({ startSmsEnrichmentWorker: startSms }))
vi.mock('@/lib/logger', () => ({ default: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))

describe('instrumentation register (#146)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    state.async = true
    state.sms = true
  })

  it('starts both workers when async processing and SMS are on', async () => {
    const { register } = await import('../instrumentation')
    await register()
    expect(startEmail).toHaveBeenCalledTimes(1)
    expect(startSms).toHaveBeenCalledTimes(1)
  })

  it('starts only the email worker when SMS is off', async () => {
    state.sms = false
    const { register } = await import('../instrumentation')
    await register()
    expect(startEmail).toHaveBeenCalledTimes(1)
    expect(startSms).not.toHaveBeenCalled()
  })

  it('starts nothing when async processing is off', async () => {
    state.async = false
    const { register } = await import('../instrumentation')
    await register()
    expect(startEmail).not.toHaveBeenCalled()
    expect(startSms).not.toHaveBeenCalled()
  })

  it('still starts the SMS worker when the email worker fails to start', async () => {
    startEmail.mockRejectedValueOnce(new Error('redis down'))
    const { register } = await import('../instrumentation')
    await register()
    expect(startSms).toHaveBeenCalledTimes(1)
  })
})
