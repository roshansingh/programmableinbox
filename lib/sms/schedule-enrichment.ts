import 'server-only'
import { after } from 'next/server'
import { config } from '@/lib/config'
import { prisma } from '@/lib/db'
import { enrichPhoneMessage } from '@/lib/llm/enrichment'
import logger from '@/lib/logger'
import { enqueueSmsEnrichment } from '@/lib/sms/enrichment-queue'

/**
 * Arranges for a stored text to be enriched (#146) without delaying Twilio's
 * answer, and never throws: the text is already safe in Postgres, so a failure
 * here must not turn the webhook into a 500.
 *
 * Async processing on: queue it (the worker retries). Off: there is no queue, so
 * enrich after the response with `after()`. That is best effort, with no retry; a
 * transient failure leaves `enrichedAt` unset, as email's synchronous path does.
 */
export async function scheduleSmsEnrichment(messageId: string): Promise<void> {
  if (config.webhooks.asyncProcessingEnabled) {
    try {
      await enqueueSmsEnrichment(messageId)
    } catch (error) {
      logger.error({ error, messageId }, 'Could not queue SMS enrichment; the text stays unenriched')
    }
    return
  }

  try {
    after(async () => {
      try {
        const settled = await enrichPhoneMessage(messageId)
        if (settled) {
          await prisma.phoneMessage.update({ where: { id: messageId }, data: { enrichedAt: new Date() } })
        }
      } catch (error) {
        logger.error({ error, messageId }, 'SMS enrichment failed after the response')
      }
    })
  } catch (error) {
    logger.error({ error, messageId }, 'Could not schedule SMS enrichment; the text stays unenriched')
  }
}
