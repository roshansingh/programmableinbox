/**
 * BullMQ queue for SMS enrichment (#146).
 *
 * The webhook has already stored the text; this queue carries only its id, so the
 * slow LLM step runs outside Twilio's response window. Separate from the email
 * queue (`lib/webhooks/queue.ts`), whose job type and dead-letter table are
 * email-specific; the Redis client and retry settings are shared with it.
 */

import { Queue } from 'bullmq'
import { getRedisClient, WEBHOOK_QUEUE_CONFIG } from '@/lib/webhooks/queue'

export const SMS_ENRICHMENT_QUEUE_NAME = 'sms-enrichment-jobs'

export interface SmsEnrichmentJobData {
  phoneMessageId: string
}

let _queue: Queue<SmsEnrichmentJobData> | null = null

function getSmsEnrichmentQueue(): Queue<SmsEnrichmentJobData> {
  if (!_queue) {
    _queue = new Queue<SmsEnrichmentJobData>(SMS_ENRICHMENT_QUEUE_NAME, { connection: getRedisClient() })
  }
  return _queue
}

/**
 * Queues one message for enrichment.
 *
 * `jobId` is the message id, so the same message can never be queued twice while a
 * job for it exists. Finished jobs are removed rather than kept (unlike email's
 * observability retention) because a retained job's id would block a later
 * re-enqueue of a message that still is not enriched.
 */
export async function enqueueSmsEnrichment(phoneMessageId: string): Promise<void> {
  await getSmsEnrichmentQueue().add(
    'sms-enrichment',
    { phoneMessageId },
    {
      jobId: phoneMessageId,
      attempts: WEBHOOK_QUEUE_CONFIG.maxAttempts,
      backoff: { type: 'exponential', delay: 1_000 },
      removeOnComplete: true,
      removeOnFail: true,
    },
  )
}

/** Closes this queue. The shared Redis client is closed by `closeQueueConnections`. */
export async function closeSmsEnrichmentQueue(): Promise<void> {
  if (_queue) {
    await _queue.close()
    _queue = null
  }
}
