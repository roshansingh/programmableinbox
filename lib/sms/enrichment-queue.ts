/**
 * BullMQ queue for SMS enrichment (#146).
 *
 * The webhook has already stored the text; this queue carries only its id, so the
 * slow LLM step runs outside Twilio's response window. Separate from the email
 * queue (`lib/webhooks/queue.ts`), whose job type and dead-letter table are
 * email-specific; the retry settings are shared with it, the Redis connection is not.
 */

import { Queue } from 'bullmq'
import { buildRedisOptions } from '@/lib/redis/connection'
import { WEBHOOK_QUEUE_CONFIG } from '@/lib/webhooks/queue'

export const SMS_ENRICHMENT_QUEUE_NAME = 'sms-enrichment-jobs'

export interface SmsEnrichmentJobData {
  phoneMessageId: string
}

let _queue: Queue<SmsEnrichmentJobData> | null = null

function getSmsEnrichmentQueue(): Queue<SmsEnrichmentJobData> {
  if (!_queue) {
    _queue = new Queue<SmsEnrichmentJobData>(SMS_ENRICHMENT_QUEUE_NAME, {
      // Its own producer connection that fails fast. The shared client retries every
      // command forever (maxRetriesPerRequest: null, offline queue on), which suits a
      // worker but would let a webhook's enqueues pile up in memory during an outage.
      connection: { ...buildRedisOptions(), enableOfflineQueue: false, maxRetriesPerRequest: 1 },
    })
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

/** Closes this queue and the producer connection it owns. */
export async function closeSmsEnrichmentQueue(): Promise<void> {
  if (_queue) {
    await _queue.close()
    _queue = null
  }
}
