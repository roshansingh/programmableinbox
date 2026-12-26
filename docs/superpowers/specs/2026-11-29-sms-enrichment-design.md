# SMS enrichment (issue #146) — design

Part of epic #139 (receive-only SMS). Builds on #142 (ingest) and #143 (UI). Parent design: `2026-11-04-sms-inbound-inbox-design.md`.

## Intent

A text such as "Your Google verification code is 482913" should arrive in the dashboard the way email does: with its one-time code pulled out, a category, and the links it contains. Chiefly this fills `PhoneMessage.extractedOtp`, which #148's `GET /api/v1/phoneInbox/{id}/otp` and the MCP `get_latest_otp` tool read; without it they always return nothing. Categories and links are the same enrichment email already gets, so an SMS reads like an email in the UI.

## Goals

- `extractedOtp`, `categories` and `metadata` (`{ links, timestamps }`) on `PhoneMessage`, with the same meaning as on `EmailMessage`.
- Deterministic extraction at ingest, on every plan, with no LLM: the OTP regex (`lib/email/extract-otp.ts`) and link extraction + CTA heuristic (`lib/email/extract-links.ts`, `cta-heuristic.ts`).
- LLM enrichment through an async queue, the same way email is processed: categories, CTA judgments for low-confidence links, timestamps, and the OTP fallback when the regex found nothing, held to the same guardrails (`Security` category required, `acceptLlmOtp` grounding).
- The SMS page shows it: an "Enrichment" side panel (categories, the code, links) and category badges on thread rows, as on the email page.

## Non-goals and anti-goals

- No automation triggers on enriched SMS (#147). No v1 API, scopes or MCP exposure (#148).
- No SMS-specific category list. The 17 email categories are reused unchanged (decided by the user).
- Anti-goal: an unvalidated model answer becoming a live "code". A mislabelled promo code in `extractedOtp` is the failure that matters; every guardrail email has applies here.
- Anti-goal: enrichment failing ingestion or making Twilio's webhook slow. Twilio waits about 15 s for an answer; prod Ollama measured around 10 s per email.
- Do not change what email enrichment does. The email system prompt, schema and queue behaviour stay byte-for-byte as they are, pinned by their existing tests.

## Decisions

Decided by the user:
1. Categories: the same 17 as email.
2. Enrichment runs through the async queue, as email does.
3. Scope includes categorization and link extraction, not just the OTP.

My calls (marked so they can be reversed):
- **Store in the webhook, enrich in the queue.** `storeIncomingSms` already stores quickly and owns dedupe and the `sms.received` quota. Only enrichment is slow. After a successful insert the webhook enqueues `{ phoneMessageId }`. Email's queue carries the whole payload and stores in the worker; SMS does not need that.
- **Separate queue and worker** (`sms-enrichment-jobs`), same attempts/backoff/removal settings as email (`WEBHOOK_QUEUE_CONFIG`). The email queue, job type and dead-letter table are email-specific. Started from `lib/instrumentation.ts` next to the email worker, under the same `ASYNC_WEBHOOK_PROCESSING_ENABLED` flag.
- **Flag off means after the response, not before it.** Email's sync path enriches inline, but Resend is not holding a 15 s clock the way Twilio is, so the SMS webhook answers first and runs enrichment afterwards with `after()` from `next/server`. Best effort: with no queue there is no retry, so a transient failure leaves `enrichedAt` unset (same honesty as email's sync path). The regex OTP and links are already stored by then.
- **Quota:** SMS shares the `llm.enrichments` metric (already decided in the parent design).
- **Link extraction is text-only.** SMS has no HTML part.
- **One enrichment engine, two row types.** Refactor `lib/llm/enrichment.ts` just enough that the load-row / plan gate / idempotency / quota / provider / guardrail / persist flow serves both `EmailMessage` and `PhoneMessage`, rather than a copy. The builder chooses the seam; the email behaviour tests (`lib/llm/__tests__/enrichment.test.ts`) must pass untouched.
- **Channel-aware prompt is a wording swap, not a second prompt.** The system prompt says "email analysis assistant" and the OTP rule says "email" in a few places. Add a `channel` option (threaded through `LLMProvider.enrich` options, both providers and `buildUserMessage`) that swaps those words and drops the subject line for SMS. One shared body, one set of category definitions; the email prompt text must not change by a character. Tuning the prompt for texts is later work and would need its own eval cases.
- **Subject is empty for SMS.** The OTP regex's subject-anchored tier simply never fires.

## Data model

Migration adds to `phone_messages`, mirroring `EmailMessage`:
- `categories text[] NOT NULL DEFAULT '{}'`
- `metadata jsonb NULL`
- `enrichedAt timestamptz(3) NULL`

`extractedOtp` exists. Existing rows get empty categories, null metadata and null `enrichedAt`; no backfill (a lazy "enrich on first view" is out of scope).

Idempotency and "already enriched" follow email: `categories.length > 0` means the LLM already looked; `enrichedAt` marks the queue step settled; a transient provider failure leaves `enrichedAt` unset so the job retries, and the quota unit is refunded.

## Ingest (`lib/services/phone-ingest.ts`)

- On insert, set `extractedOtp = extractOtp(body)` and `metadata = { links: classifyLinks(extractLinks({ text: body, html: '' })), timestamps: [] }`.
- `storeIncomingSms` currently returns only an outcome string. It must also yield the new message id (for the job), without changing what the route answers to Twilio for any outcome.
- Async mode enqueues after the insert, awaited, with `jobId = phoneMessageId` so the same message can never be queued twice. **A failed enqueue does not fail the webhook** (my call): unlike email, where the payload is not stored until the worker runs, the text is already safe in Postgres, and answering 500 would depend on Twilio retrying a 5xx, which is unverified. It is logged at `error`; the message keeps its regex code and links and stays unenriched (see Known gap).
- A `duplicate` outcome whose row has `enrichedAt IS NULL` re-enqueues in async mode (a no-op while the original job is still queued, because of the `jobId`; `removeOnComplete`/`removeOnFail` are set so a finished job's id does not block it). This covers Twilio re-delivering after an earlier enqueue failed.
- The route's status codes for `no-inbox`, `dropped` and `duplicate` do not change.

## Queue and worker

- `lib/sms/enrichment-queue.ts` (queue, job type `{ phoneMessageId }`, enqueue helper) and `lib/sms/enrichment-worker.ts`. Reuse `buildRedisOptions`; the worker gets its own connection (same blocking-connection rule as email).
- Job: load the message; skip if gone or `enrichedAt` set; run enrichment; set `enrichedAt` only when enrichment reports settled (a plan without `llmEnrichment`, no provider, exhausted quota and "already enriched" are settled, a provider error is not). On the final failed attempt log at `error`; no dead-letter table (the message is already stored; nothing is lost).
- Graceful shutdown wired the same way as the email worker.

## Enrichment behaviour

Same as `enrichMessage` for email, applied to a phone row: gate on `plan.limits.llmEnrichment`, consume `llm.enrichments` after the idempotency check, send only low-confidence links (sanitised) for CTA review, ask for the OTP only when the regex found none, reject an empty categories answer as a retryable failure, accept an LLM code only when `Security` is among the categories and `acceptLlmOtp` confirms evidence and code against the text the model was shown, write once while `extractedOtp IS NULL`, categories and metadata in one transaction with the code. The `llm.enrich_message` OTel span covers the SMS path.

## API and serializers

`lib/serializers/app/phone-message.ts` (an allowlist) adds `categories` and `metadata`; `PhoneMessage` in `lib/api/phones.api.ts` gets the same. `enrichedAt` stays internal. The thread list row is the thread's latest message, so it carries `categories` automatically.

## UI (`app/phones/[id]/page.tsx`)

- Category badges on thread rows (up to three, as the email list does) and on the conversation header for the selected message.
- An "Enrichment" side panel, shown at `lg` and up when the selected message has categories, a code or link content, matching `app/emails/[id]/page.tsx`: Categories, OTP with copy, Metadata (links).
- "Selected message" in a thread view: the newest message by default, changeable by clicking a bubble. The builder may choose the exact affordance; a bubble that was clicked must be visibly selected.
- `categoryBadgeClassName` and `hasMetadataContent` currently live inside the email page. Move them to a shared module both pages import, not duplicated.
- Show nothing, not an empty panel, for a message with no enrichment. A plan without `llmEnrichment` still has regex OTP and links.

## Review Focus (inputs the tests above do not exercise)

1. A Twilio re-delivery after a failed enqueue: the row exists and the dedupe pre-check returns `duplicate`. Defined above (re-enqueue when `enrichedAt` is null); pin it with a test, including that two re-deliveries do not create two jobs.
2. Short code SMS shapes. `lib/email/extract-otp.ts` is shared with email and is **not changed** by this issue. Pin current behaviour: "Your Google verification code is 482913." stores `482913`; "G-482913 is your Google verification code." (hyphen-prefixed) and a bare "482913" are **not** matched by the regex (verified while building Task 1; the reviewer's and my first assumption that the hyphenated form matched was wrong) and reach the LLM fallback, where each is stored only if `Security` is among the categories and `acceptLlmOtp` accepts the evidence. A test that documents this beats a regex change that would need the email eval corpus re-run.
3. A text containing a URL with a one-time token in its query string: the link goes to the provider only after the existing sanitiser strips query and fragment; confirm the SMS path calls it.
4. MMS with an empty body: no enrichment call at all (nothing to classify), and `enrichedAt` set so it does not retry forever.
5. Enrichment runs after the number changed hands or the organization lost its plan between enqueue and processing: it enriches the row where it was stored under that row's organization, and a plan without `llmEnrichment` is a settled skip.

## Known gap

If the provider is down longer than the retry window (`WEBHOOK_QUEUE_MAX_ATTEMPTS` with exponential backoff from 1 s), or an enqueue failed and Twilio never re-delivers, a text stays with `enrichedAt` null. If the regex also missed its code, `extractedOtp` stays null and #148's OTP lookup will not find it. This design logs it and does not re-drive; a sweeper for `enrichedAt IS NULL` rows is a follow-up.

## Left to the builder

File layout inside the seams above, the exact shape of the shared enrichment refactor, the "selected message" affordance, test organization, and the CLAUDE.md section (a short "SMS enrichment (issue #146)" subsection).
