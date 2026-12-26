/**
 * BullMQ worker for SMS enrichment (#146).
 *
 * Unlike the email worker, an unsettled enrichment THROWS so BullMQ retries with
 * backoff: the text is already stored, so the job's only purpose is the LLM step,
 * and completing it unsettled would drop it for good. No dead-letter table: after
 * the last attempt nothing is lost (the message and its regex code and links are
 * stored); it is logged and stays `enrichedAt = null`.
 */

import { Worker, type Job } from 'bullmq'
import { Redis } from 'ioredis'
import { enrichPhoneMessage } from '@/lib/llm/enrichment'
import { prisma } from '@/lib/db'
import logger from '@/lib/logger'
import { buildRedisOptions, WEBHOOK_QUEUE_CONFIG } from '@/lib/webhooks/queue'
import { SMS_ENRICHMENT_QUEUE_NAME, type SmsEnrichmentJobData } from './enrichment-queue'

export async function processSmsEnrichmentJob(job: Job<SmsEnrichmentJobData>): Promise<void> {
  const { phoneMessageId } = job.data

  const message = await prisma.phoneMessage.findUnique({
    where: { id: phoneMessageId },
    select: { id: true, enrichedAt: true, deletedAt: true },
  })
  if (!message || message.deletedAt !== null || message.enrichedAt !== null) return

  // Never throws; true means settled (enriched or definitively skipped).
  const settled = await enrichPhoneMessage(phoneMessageId)
  if (settled) {
    await prisma.phoneMessage.update({ where: { id: phoneMessageId }, data: { enrichedAt: new Date() } })
    return
  }

  const maxAttempts = job.opts.attempts ?? WEBHOOK_QUEUE_CONFIG.maxAttempts
  if (job.attemptsMade + 1 >= maxAttempts) {
    logger.error(
      { phoneMessageId, attempts: job.attemptsMade + 1 },
      '[sms-enrichment-worker] giving up: message stays unenriched',
    )
  }
  throw new Error('SMS enrichment did not settle')
}

let _worker: Worker<SmsEnrichmentJobData> | null = null

export async function startSmsEnrichmentWorker(): Promise<void> {
  if (!_worker) {
    // Own connection: a worker's blocking commands must not share the queue's.
    _worker = new Worker<SmsEnrichmentJobData>(SMS_ENRICHMENT_QUEUE_NAME, processSmsEnrichmentJob, {
      connection: new Redis(buildRedisOptions()),
      concurrency: WEBHOOK_QUEUE_CONFIG.concurrencyPerInbox,
    })
    _worker.on('failed', (job, error) => {
      logger.warn({ jobId: job?.id, attempt: job?.attemptsMade, error }, '[sms-enrichment-worker] attempt failed')
    })
  }
  await _worker.waitUntilReady()
  logger.info('[sms-enrichment-worker] started')
}

export async function closeSmsEnrichmentWorker(): Promise<void> {
  if (_worker) {
    await _worker.close()
    _worker = null
  }
}
