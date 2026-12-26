import { trace, SpanStatusCode } from '@opentelemetry/api'
import { prisma } from '@/lib/db'
import type { Prisma } from '@/lib/generated/prisma/client'
import { CommercialProvider } from '@/lib/commercial/provider'
import logger from '@/lib/logger'
import { getProvider } from './factory'
import { MAX_PROMPT_BODY_LENGTH } from './prompt'
import type { EnrichmentMetadata, CandidateLink, EnrichOptions } from './types'
import type { ClassifiedLink } from '@/lib/email/cta-heuristic'
import { acceptLlmOtp } from '@/lib/email/extract-otp'

const tracer = trace.getTracer('programmableinbox.llm')

/** How many low-confidence links to send the LLM for CTA review per message. */
const MAX_CTA_CANDIDATES = 10
/** Caps on what a single candidate link contributes to the prompt (see sanitizeCandidateForPrompt). */
const MAX_CANDIDATE_URL_LENGTH = 200
const MAX_CANDIDATE_LABEL_LENGTH = 100

/**
 * Strips query string, fragment, and any userinfo before a candidate link's
 * URL leaves the process for the LLM prompt, and caps both URL and label
 * length. CTA classification only needs the origin/path/label; the query
 * string is exactly where a tracking or one-time-token value would live
 * (bodyText already omits hrefs entirely, for the same reason — see
 * lib/email/extract-body-text.ts), so sending it verbatim to a third-party
 * provider would newly disclose it. The length caps guard against a single
 * pathological label/URL (unbounded anchor text, a huge tracking path)
 * blowing up the prompt across up to MAX_CTA_CANDIDATES links. The
 * *original*, untruncated link (from `candidateLinks`, not this function's
 * output) is what the index-based merge in enrichMessageInner matches
 * against — never this sanitized copy.
 */
function sanitizeCandidateForPrompt(link: ClassifiedLink): CandidateLink {
  let url = link.url
  try {
    const parsed = new URL(link.url)
    parsed.username = ''
    parsed.password = ''
    parsed.search = ''
    parsed.hash = ''
    url = parsed.toString()
  } catch {
    // extractLinks (lib/email/extract-links.ts) only ever stores a URL that
    // already parsed successfully, so this is unreachable in practice — but
    // never forward an unparseable value to the prompt unsanitized.
  }
  url = url.slice(0, MAX_CANDIDATE_URL_LENGTH)
  const label = link.label?.slice(0, MAX_CANDIDATE_LABEL_LENGTH)
  return label ? { url, label } : { url }
}

/** Removes query, fragment and credentials from every http(s) URL in free text. */
function stripUrlSecrets(text: string): string {
  return text.replace(/https?:\/\/[^\s<>]+/gi, (match) => {
    // Quotes are consumed with the URL, so a quoted query value is stripped whole;
    // trailing sentence punctuation and quotes are not part of it, and are kept.
    const trailing = /[.,;:!?)\]'"]+$/.exec(match)?.[0] ?? ''
    const raw = trailing ? match.slice(0, -trailing.length) : match
    // A bracketed IPv6 host ends in a bracket that looks like punctuation, so try the
    // whole match as well before giving up on parsing.
    for (const candidate of [raw, match]) {
      try {
        const parsed = new URL(candidate)
        parsed.username = ''
        parsed.password = ''
        parsed.search = ''
        parsed.hash = ''
        return parsed.toString() + (candidate === raw ? trailing : '')
      } catch {
        // try the next candidate
      }
    }
    // Unparseable: never forward the original. Cut the query and fragment and drop
    // any credentials by hand.
    return raw.replace(/[?#].*$/s, '').replace(/^(https?:\/\/)[^/]*@/i, '$1') + trailing
  })
}

/** What the engine needs from a stored row, whichever table it came from. */
type EnrichTarget = {
  subject: string
  /** The text the model is shown (cut to MAX_PROMPT_BODY_LENGTH by the engine). */
  text: string
  extractedOtp: string | null
  categories: string[]
  metadata: unknown
  organizationId: string
}

/**
 * The seam between the shared engine and one message table. `classification` and
 * `otp` return un-awaited Prisma operations so the engine can run them alone or
 * together in one transaction.
 */
type EnrichStore = {
  channel: 'email' | 'sms'
  /** Extra options for the provider; email passes none, so its call is unchanged. */
  providerOptions: Pick<EnrichOptions, 'channel'>
  /** The row, or null when it is gone (or soft-deleted) and there is nothing to do. */
  load(id: string): Promise<EnrichTarget | null>
  /** True when there is nothing worth sending to a model (checked before quota is spent). */
  isEmpty(target: EnrichTarget): boolean
  classification(id: string, data: { categories: string[]; metadata: EnrichmentMetadata }): Prisma.PrismaPromise<unknown>
  otp(id: string, code: string): Prisma.PrismaPromise<unknown>
}

const emailStore: EnrichStore = {
  channel: 'email',
  providerOptions: {},
  async load(id) {
    const message = await prisma.emailMessage.findUnique({
      where: { id },
      select: {
        id: true,
        subject: true,
        text: true,
        bodyText: true,
        extractedOtp: true,
        categories: true,
        metadata: true,
        organizationId: true,
      },
    })
    if (!message) return null
    // `text` is the raw sender-provided plain-text MIME part and is empty
    // for HTML-only mail; `bodyText` is derived at ingestion (route.ts) and
    // falls back to HTML-extracted text in that case, so it's what actually
    // contains content for those messages.
    return { ...message, text: message.bodyText ?? message.text }
  },
  isEmpty: () => false,
  classification: (id, data) => prisma.emailMessage.update({ where: { id }, data }),
  otp: (id, code) => prisma.emailMessage.updateMany({ where: { id, extractedOtp: null }, data: { extractedOtp: code } }),
}

const phoneStore: EnrichStore = {
  channel: 'sms',
  providerOptions: { channel: 'sms' },
  async load(id) {
    const message = await prisma.phoneMessage.findUnique({
      where: { id },
      select: {
        id: true,
        body: true,
        extractedOtp: true,
        categories: true,
        metadata: true,
        organizationId: true,
        deletedAt: true,
      },
    })
    if (!message || message.deletedAt !== null) return null
    // Unlike email's bodyText, an SMS body carries its URLs verbatim, and a magic
    // link's token lives in the query string; strip it before the text leaves the
    // process, as sanitizeCandidateForPrompt does for the candidate list.
    return { ...message, subject: '', text: stripUrlSecrets(message.body) }
  },
  // An MMS with no text has nothing to classify.
  isEmpty: (target) => target.text.trim() === '',
  classification: (id, data) => prisma.phoneMessage.update({ where: { id }, data }),
  otp: (id, code) => prisma.phoneMessage.updateMany({ where: { id, extractedOtp: null }, data: { extractedOtp: code } }),
}

/**
 * Best-effort LLM enrichment. Never throws (so it can't fail ingestion), but
 * returns whether the step is *settled*:
 *  - `true`  — enriched, or a definitive no-op (no provider, not entitled,
 *              already enriched, message gone). Nothing to retry.
 *  - `false` — a transient failure (provider/network error). The caller should
 *              NOT mark the step complete, so it can be re-attempted rather than
 *              permanently skipped (F19).
 */
export async function enrichMessage(messageId: string): Promise<boolean> {
  return enrich(messageId, emailStore)
}

/** The same enrichment for a stored text message (#146); same contract as `enrichMessage`. */
export async function enrichPhoneMessage(messageId: string): Promise<boolean> {
  return enrich(messageId, phoneStore)
}

async function enrich(messageId: string, store: EnrichStore): Promise<boolean> {
  return tracer.startActiveSpan('llm.enrich_message', async (span) => {
    span.setAttribute('programmableinbox.message_id', messageId)
    span.setAttribute('programmableinbox.channel', store.channel)
    try {
      const settled = await enrichMessageInner(messageId, store)
      span.setAttribute('programmableinbox.enrichment.settled', settled)
      if (!settled) {
        span.setStatus({ code: SpanStatusCode.ERROR, message: 'enrichment failed transiently' })
      }
      return settled
    } catch (error) {
      // Defensive: enrichMessageInner's own catch-all means this should never
      // fire today, but if that contract ever changes silently, the span
      // should record the exception rather than end with an UNSET status.
      // Returns false rather than rethrowing — unlike
      // lib/webhooks/worker.ts's processEmailWebhookJob, enrichMessage's
      // contract (see doc comment above) is to never throw, so an
      // unexpected error is treated the same as a transient failure.
      span.recordException(error as Error)
      span.setStatus({ code: SpanStatusCode.ERROR })
      return false
    } finally {
      span.end()
    }
  })
}

async function enrichMessageInner(messageId: string, store: EnrichStore): Promise<boolean> {
  const provider = getProvider()
  if (!provider) {
    logger.info('[enrichMessage] skip: no provider (LLM_PROVIDER not set or unrecognised)')
    return true
  }

  try {
    const message = await store.load(messageId)
    if (!message) {
      logger.info({ messageId }, '[enrichMessage] skip: message not found')
      return true
    }

    // A plan without LLM enrichment is a *settled* skip, not a transient one:
    // retrying would produce the same answer forever, and the caller would
    // never mark the step complete.
    const plan = await CommercialProvider.plans.resolve(message.organizationId)
    if (!plan.limits.llmEnrichment) {
      logger.info(
        { organizationId: message.organizationId, planCode: plan.planCode },
        '[enrichMessage] skip: plan excludes llm enrichment',
      )
      return true
    }

    // categories is written only by this step — deterministic extraction,
    // wherever a message row is created (app/api/webhooks/email/route.ts for
    // inbound, app/api/app/emailInbox/[id]/send/route.ts for outbound), never
    // touches it — so a non-empty array is an accurate "the LLM already
    // looked at this" signal. `metadata` can no longer be used for this:
    // every EmailMessage creation path now populates it with
    // deterministically-extracted links, for every plan.
    if (message.categories.length > 0) {
      logger.info({ messageId }, '[enrichMessage] skip: already enriched')
      return true
    }

    // Nothing to classify (an MMS with no text): settled, and before quota is spent.
    if (store.isEmpty(message)) {
      logger.info({ messageId }, '[enrichMessage] skip: nothing to classify')
      return true
    }

    // Metered after the idempotency check, so a re-run over an already-enriched
    // message costs nothing. Exhausting the meter is a *settled* skip like the
    // feature switch above: retrying would give the same answer until the
    // period rolls over, so the caller must mark the step done rather than
    // re-queue it indefinitely.
    const quota = await CommercialProvider.quota.consume(
      message.organizationId,
      'llm.enrichments',
      1,
      plan,
    )
    if (!quota.allowed) {
      logger.info(
        { organizationId: message.organizationId, limit: quota.limit, used: quota.used },
        '[enrichMessage] skip: enrichment quota exhausted',
      )
      return true
    }

    const storedMetadata: EnrichmentMetadata = {
      links: Array.isArray((message.metadata as { links?: unknown })?.links)
        ? ((message.metadata as unknown as EnrichmentMetadata).links)
        : [],
      timestamps: Array.isArray((message.metadata as { timestamps?: unknown })?.timestamps)
        ? ((message.metadata as unknown as EnrichmentMetadata).timestamps)
        : [],
    }
    // Only links the heuristic couldn't classify confidently go to the LLM —
    // see lib/email/cta-heuristic.ts. Capped so a marketing email with dozens
    // of tracking links doesn't blow up the prompt. Kept as the ClassifiedLink
    // subset (not yet narrowed to {url, label}) so its array position doubles
    // as the index the provider references in ctaJudgments — see lib/llm/types.ts.
    const candidateLinks = storedMetadata.links
      .filter((link) => link.ctaConfidence === 'low')
      .slice(0, MAX_CTA_CANDIDATES)
    const candidateLinksForPrompt = candidateLinks.map(sanitizeCandidateForPrompt)

    logger.info(
      { messageId, candidateLinkCount: candidateLinks.length },
      '[enrichMessage] calling provider.enrich',
    )
    try {
      // `text` is the raw sender-provided plain-text MIME part and is empty
      // for HTML-only mail; `bodyText` is derived at ingestion (route.ts) and
      // falls back to HTML-extracted text in that case, so it's what actually
      // contains content for those messages.
      //
      // Cut once, here, and hand this exact string to both the provider and
      // acceptLlmOtp below. buildUserMessage would truncate on its own, but
      // then the grounding check would run against a longer string than the
      // model was shown.
      const promptText = message.text.slice(0, MAX_PROMPT_BODY_LENGTH)
      // Only ask for an OTP when the ingestion-time regex found none.
      // extractedOtp is written once, at insert, by nothing but that regex
      // (see the write in app/api/webhooks/email/route.ts), so null here
      // means "the regex missed", and a non-null value is never revisited.
      const wantOtp = message.extractedOtp === null
      const result = await provider.enrich(message.subject, promptText, candidateLinksForPrompt, {
        extractOtp: wantOtp,
        ...store.providerOptions,
      })

      // The system prompt requires "Always include at least one" category
      // (lib/llm/prompt.ts), so an empty array here is never a legitimate
      // answer — it's the adapters' shared fallback for a refusal, a missing
      // tool_use block, or a non-length parse failure (see providers/*.ts).
      // Persisting it would be indistinguishable from a genuine "checked and
      // found nothing", permanently marking this message settled — with the
      // categories.length > 0 check above then unable to tell a real prior
      // attempt apart from one that never ran, so a retry (e.g. after this
      // update succeeds but the caller's enrichedAt write fails) would bill
      // the provider again. Throw instead, so this goes through the same
      // refund-and-retry path as a transient provider error.
      if (result.categories.length === 0) {
        throw new Error('[enrichMessage] provider returned no categories')
      }

      // The model's answer is a proposal, not a fact, and a mislabelled
      // discount code is the failure that matters here, so two independent
      // checks must both pass:
      //  - the model's own classification must agree: an email it did not
      //    tag Security is not one it believes carries a login code, however
      //    plausible the token looks. This deliberately costs some recall (a
      //    real code on an email tagged Primary/Notifications is dropped) for
      //    fewer false positives;
      //  - acceptLlmOtp must confirm the quoted evidence and the code against
      //    the text the model was shown, with deterministic rules.
      // A null/rejected answer is a normal "no code here", not a failure —
      // unlike an empty categories list it must not refund and retry, since
      // every retry would give the same answer.
      const otpProposed = wantOtp && result.otp !== null
      const recoveredOtp =
        otpProposed && result.categories.includes('Security')
          ? acceptLlmOtp({ otp: result.otp, evidence: result.otpEvidence }, promptText, message.subject)
          : null
      // Never log the code or its evidence: the code is a live credential.
      logger.info(
        {
          messageId,
          categories: result.categories,
          otpProposed,
          otpRecovered: recoveredOtp !== null,
        },
        '[enrichMessage] done',
      )

      // Patch isCta/ctaConfidence onto the matching stored link by candidate
      // index — never add, remove, or reorder links here. extractedOtp is
      // written only as the fallback above, and only while it is still null; a
      // code the regex found (or another job stored first) is never overwritten.
      const mergedLinks = storedMetadata.links.map((link) => {
        const candidateIndex = candidateLinks.findIndex((c) => c.url === link.url)
        if (candidateIndex === -1) return link
        const judgment = result.ctaJudgments.find((j) => j.i === candidateIndex)
        return judgment ? { ...link, isCta: judgment.isCta, ctaConfidence: 'high' as const } : link
      })

      const saveClassification = store.classification(messageId, {
        categories: result.categories,
        metadata: { links: mergedLinks, timestamps: result.timestamps },
      })
      if (recoveredOtp === null) {
        await saveClassification
      } else {
        // One transaction with the categories on purpose: the
        // refund-on-failure and idempotency reasoning around this write covers
        // the OTP for free, which two independent statements would not (the
        // second failing would leave the message "already enriched" and the
        // code lost).
        //
        // Guarded on extractedOtp still being null because wantOtp was read
        // before the provider call, and the worker can run two enrichments of
        // one message at once (duplicate delivery, a retry overlapping the
        // original). Both can read null and be handed different accepted
        // codes; without the guard the later write silently replaces the
        // earlier one. With it, "write once while null" holds in the database
        // rather than only in this process. A count of 0 is therefore a
        // normal outcome (another job stored a code first), not a failure.
        await prisma.$transaction([
          saveClassification,
          store.otp(messageId, recoveredOtp),
        ])
      }
    } catch (error) {
      // The unit isn't earned until the result is actually persisted: if the
      // provider call succeeds but the update below fails, categories stays
      // empty, so a retry would call the (billable) provider again for the
      // same message unless this refunds the first attempt too.
      await CommercialProvider.quota.refund(message.organizationId, 'llm.enrichments', 1, plan)
      throw error
    }
    return true
  } catch (error) {
    logger.error({ messageId, error }, '[enrichMessage] LLM enrichment failed')
    return false
  }
}
