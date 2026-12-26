import 'server-only'
import { isUniqueViolation } from '@/lib/api-helpers'
import { CommercialProvider } from '@/lib/commercial/provider'
import { prisma } from '@/lib/db'
import { deriveIngestionFields } from '@/lib/email/derive-ingestion-fields'
import logger from '@/lib/logger'
import type { ParsedInboundSms } from '@/lib/sms/webhook'

/**
 * - `stored`: a new row was written.
 * - `duplicate`: Twilio re-delivered a MessageSid we already have.
 * - `dropped`: the organization is over its plan quota; nothing was stored.
 * - `no-inbox`: no active inbox holds the number the message was addressed to.
 */
export type IngestOutcome = 'stored' | 'duplicate' | 'dropped' | 'no-inbox'

/**
 * What the webhook needs after ingest. `messageId` is the row the text lives in:
 * the new one when `stored`, the existing one when `duplicate`, `null` when nothing
 * was stored. `needsEnrichment` is true for a new row and for a duplicate whose row
 * has not been enriched yet, so a re-delivery after a failed enqueue can enqueue
 * again (#146).
 */
export type IngestResult = {
  outcome: IngestOutcome
  messageId: string | null
  needsEnrichment: boolean
}

/** An outcome that left no row to enrich. */
function nothingStored(outcome: 'dropped' | 'no-inbox'): IngestResult {
  return { outcome, messageId: null, needsEnrichment: false }
}

function duplicateOf(row: { id: string; enrichedAt: Date | null } | null): IngestResult {
  return { outcome: 'duplicate', messageId: row?.id ?? null, needsEnrichment: row !== null && row.enrichedAt === null }
}

/**
 * Stores one inbound SMS.
 *
 * Only an `active` inbox receives. At most one live row can hold a number (the
 * partial unique index from #141), so this lookup cannot match two
 * organizations; a number that changed hands resolves to its current holder, and
 * old messages stay with the row they arrived on. A `pending` inbox is skipped:
 * its purchase has not been confirmed, and the window is the instant between
 * Twilio selling the number and our activating write.
 *
 * Quota follows the email path (`storeIncomingEmail`), for the same reasons:
 * consumed *before* the insert, because the statement behind `consume` is
 * atomic and consuming afterwards would let concurrent deliveries all observe
 * the same usage; refunded when the insert did not add a row, because Twilio
 * retries and every retry would otherwise spend an allowance never used.
 *
 * Throws on a store failure that is not a duplicate, *after* refunding, so the
 * route can answer 500 and Twilio may retry. Everything else is an outcome, not
 * an error: answering non-2xx for an unknown number or a full quota would only
 * make Twilio retry something that can never succeed.
 */
export async function storeIncomingSms(msg: ParsedInboundSms): Promise<IngestResult> {
  const inbox = await prisma.phoneInbox.findFirst({
    where: { phoneNumber: msg.to, status: 'active', deletedAt: null },
    select: { id: true, organizationId: true },
  })
  if (!inbox) {
    logger.info({ externalId: msg.externalId, to: msg.to }, 'Inbound SMS for a number with no active inbox')
    return nothingStored('no-inbox')
  }

  // Resolved once and threaded through every quota call, as email does.
  const plan = await CommercialProvider.plans.resolve(inbox.organizationId)

  // A subscription that lapses resolves to a plan without phone inboxes, but the
  // number stays active at Twilio until someone releases it, and a plan with no
  // SMS limit key means "unlimited". The feature flag is what stops that traffic.
  if (!plan.limits.phoneInboxesEnabled) {
    await CommercialProvider.quota.increment(inbox.organizationId, 'sms.dropped', 1, plan)
    logger.warn(
      { phoneInboxId: inbox.id, organizationId: inbox.organizationId, externalId: msg.externalId, planCode: plan.planCode },
      'Inbound SMS dropped: the organization plan does not include phone inboxes',
    )
    return nothingStored('dropped')
  }

  // Checked before consuming, not after: a retry that consumed a unit and refunded
  // it on the unique violation would hold that unit for the interval in between,
  // and a different message arriving at the cap would be refused for good. Only a
  // truly concurrent delivery of the same sid still reaches the refund below, which
  // cannot be closed without quota and insert sharing a transaction.
  const existing = await prisma.phoneMessage.findUnique({
    where: { externalId: msg.externalId },
    select: { id: true, enrichedAt: true },
  })
  if (existing) return duplicateOf(existing)

  // The deterministic part of enrichment, on every plan and with no LLM: the same
  // regex code and link extraction email gets (a text has no HTML part and no
  // subject). Computed before the quota is consumed so a throw here cannot leak a
  // unit. The LLM step, when the plan has it, runs later from a queue.
  const { extractedOtp, links } = deriveIngestionFields({ text: msg.body, html: '' })

  const quota = await CommercialProvider.quota.consume(inbox.organizationId, 'sms.received', 1, plan)

  if (!quota.allowed) {
    // Dropped, not stored-and-flagged: it cannot be recovered by upgrading.
    // `sms.dropped` is what lets the dashboard say how much was lost.
    await CommercialProvider.quota.increment(inbox.organizationId, 'sms.dropped', 1, plan)
    logger.warn(
      {
        phoneInboxId: inbox.id,
        organizationId: inbox.organizationId,
        externalId: msg.externalId,
        limit: quota.limit,
        used: quota.used,
      },
      'Inbound SMS dropped: organization is over its plan quota',
    )
    return nothingStored('dropped')
  }

  try {
    const created = await prisma.phoneMessage.create({
      data: {
        phoneInboxId: inbox.id,
        organizationId: inbox.organizationId,
        from: msg.from,
        to: msg.to,
        body: msg.body,
        mediaCount: msg.mediaCount,
        externalId: msg.externalId,
        threadId: `${inbox.id}:${msg.from}`,
        extractedOtp,
        metadata: { links, timestamps: [] },
      },
      select: { id: true },
    })
    return { outcome: 'stored', messageId: created.id, needsEnrichment: true }
  } catch (error) {
    // The refund is best effort. If it throws too (likely in the same outage),
    // letting it escape would replace the error that explains the failure.
    try {
      await CommercialProvider.quota.refund(inbox.organizationId, 'sms.received', 1, plan)
    } catch (refundError) {
      logger.error(
        { error: refundError, organizationId: inbox.organizationId, externalId: msg.externalId },
        'Could not refund an inbound SMS quota unit',
      )
    }

    if (isUniqueViolation(error, 'externalId')) {
      logger.info({ phoneInboxId: inbox.id, externalId: msg.externalId }, 'Duplicate inbound SMS skipped')
      // The concurrent winner's row, so a re-delivery can still be enriched.
      return duplicateOf(
        await prisma.phoneMessage.findUnique({
          where: { externalId: msg.externalId },
          select: { id: true, enrichedAt: true },
        }),
      )
    }

    logger.error({ error, phoneInboxId: inbox.id, externalId: msg.externalId }, 'Failed to store inbound SMS')
    throw error
  }
}
