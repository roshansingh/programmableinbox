# SMS Enrichment Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Fill `extractedOtp`, `categories` and link `metadata` on inbound SMS (regex at ingest, LLM through an async queue) and show them on the phone inbox page.

**Architecture:** `storeIncomingSms` stores the deterministic fields and returns the new message id; the webhook enqueues `{ phoneMessageId }` on a new `sms-enrichment-jobs` queue (or, with the async flag off, enriches in `after()`); a new worker calls `enrichPhoneMessage`, a second entry point onto the existing enrichment flow in `lib/llm/enrichment.ts`. The UI adds category badges and an Enrichment panel.

**Tech Stack:** Next.js 16, Prisma 7 (raw-SQL migrations), BullMQ/ioredis, Vitest (node + ui + real-Postgres integration), MSW.

**Spec:** `docs/superpowers/specs/2026-11-29-sms-enrichment-design.md` (read it first; it holds the rationale and the rulings).

## Global Constraints

- Worktree `.claude/worktrees/sms-enrichment`, branch `worktree-sms-enrichment`. TDD: watch every new test fail for the right reason before writing code.
- Unit tests: `npm run test -- <path>`; UI tests need `--project ui` (plain `npx vitest` breaks on Node webstorage). Integration: `npx vitest run -c vitest.integration.config.ts <file>`. Run `npm run test` and `npm run test:integration` before the PR.
- Email behaviour must not change: `lib/llm/__tests__/enrichment.test.ts`, `prompt.test.ts`, `types.test.ts`, the provider tests and `app/emails/**` tests pass untouched.
- `process.env` is read only in `lib/config/**`. Logging is `logger.error({ error }, 'msg')`. Never log an OTP or its evidence.
- `PhoneMessage` is not in `SOFT_DELETE_MODELS`: every query and raw SQL writes `"deletedAt" IS NULL` by hand.
- Serializers are allowlists; `enrichedAt` and `organizationId` stay out.
- `lib/email/extract-otp.ts` is shared with email and is not modified.
- Migrations are raw SQL under `prisma/migrations/<timestamp>_<name>/`.
- Git: stage files by name, never `git add -A -f`; `docs/superpowers` is gitignored, so `git add -f` that one file. The worktree guard rejects compound shell commands and `$(...)`; use one simple command per call and the Edit/Write tools for files.
- Commit messages end with `Claude-Session: https://claude.ai/code/session_01F5Er5oaNJ3A7EUKqDuvMEr`.

## Review Focus

1. A Twilio re-delivery after a failed enqueue re-enqueues (Task 5), and two re-deliveries create one job.
2. Short-code texts: `"Your Google verification code is 482913."` is regex-matched at ingest; `"G-482913 is your Google verification code."` and a bare `"482913"` are **not** (Task 1 verified this; the regex is shared with email and stays as is) and are stored only via the `Security` + `acceptLlmOtp` fallback (Task 3).
3. A URL with a token in its query string reaches the provider with query and fragment stripped (Task 3).
4. An MMS with an empty body makes no provider call, consumes no quota, and is settled (Task 3).
5. A plan without `llmEnrichment`, or a message soft-deleted or already enriched by the time the job runs, is a settled no-op (Tasks 3 and 4).

---

### Task 1: Schema and deterministic fields at ingest

**Files:**
- Modify: `prisma/schema.prisma` (`PhoneMessage`), `lib/services/phone-ingest.ts`
- Create: `prisma/migrations/20261129090000_phone_message_enrichment/migration.sql`
- Test: `test/integration/phone-ingest.integration.test.ts`, `test/integration/phone-message-schema.integration.test.ts`

**Interfaces:**
- Produces: `PhoneMessage.categories String[] @default([])`, `metadata Json?`, `enrichedAt DateTime? @db.Timestamptz(3)` (no GIN index: nothing filters on categories yet).
- Produces: `type IngestResult = { outcome: IngestOutcome; messageId: string | null; needsEnrichment: boolean }`; `storeIncomingSms(msg: ParsedInboundSms): Promise<IngestResult>`. `stored` → new id, `needsEnrichment: true`. `duplicate` (pre-check or `P2002`) → the existing row's id and `needsEnrichment: existing.enrichedAt === null`. `dropped` / `no-inbox` → `messageId: null`, `false`.

- [ ] **Step 1: Write failing tests.** Schema: a fresh `PhoneMessage` has `categories == []`, `metadata == null`, `enrichedAt == null`. Ingest: a stored text `"Your Google verification code is 482913. Do not share it."` has `extractedOtp === '482913'` and `metadata.links == []` with `timestamps == []`; a text containing `https://example.com/verify?token=abc` has that URL in `metadata.links` with `ctaConfidence` present; an empty-body MMS (`body: ''`, `mediaCount: 2`) stores with `extractedOtp === null`. Result shape: stored returns `{ outcome: 'stored', messageId: <row id>, needsEnrichment: true }`; a repeat of the same sid returns `outcome: 'duplicate'` with the same id and `needsEnrichment: true`, and `false` once `enrichedAt` is set; the concurrent-loser (`P2002`) path returns the winner's id. Update existing assertions in the file that compare the return to a bare string.
- [ ] **Step 2: Run** `npx vitest run -c vitest.integration.config.ts test/integration/phone-ingest.integration.test.ts test/integration/phone-message-schema.integration.test.ts`. Expected: FAIL (columns missing / return is a string).
- [ ] **Step 3: Add the three columns and the migration SQL** (`ALTER TABLE "phone_messages" ADD COLUMN "categories" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[], ADD COLUMN "metadata" JSONB, ADD COLUMN "enrichedAt" TIMESTAMPTZ(3);`), run `npx prisma generate`.
- [ ] **Step 4: Implement the new `storeIncomingSms` return and the fields.** Call `deriveIngestionFields({ text: msg.body, html: '' })` (`lib/email/derive-ingestion-fields.ts`) and write `extractedOtp` and `metadata: { links, timestamps: [] }` on create. Update the doc comment on `PhoneMessage.extractedOtp` in the schema ("Populated by regex at ingest and by enrichment").
- [ ] **Step 5: Update `app/api/webhooks/sms/route.ts`** only as far as the new return type requires (ignore the result for now; wiring is Task 5). Update any other caller or test that used the old string return (`grep storeIncomingSms`).
- [ ] **Step 6: Run** the two integration files plus `npm run test -- lib/sms app/api/webhooks`. Expected: PASS.
- [ ] **Step 7: Commit** (`prisma/schema.prisma`, the migration, `lib/services/phone-ingest.ts`, `app/api/webhooks/sms/route.ts`, the tests): `feat(sms): store regex code and links at ingest, return the message id (#146)`.

### Task 2: Channel-aware prompt

**Files:**
- Modify: `lib/llm/types.ts` (`EnrichOptions`), `lib/llm/prompt.ts`, `lib/llm/providers/anthropic.ts`, `lib/llm/providers/openai-compat.ts`
- Test: `lib/llm/__tests__/prompt.test.ts`, `anthropic.test.ts`, `openai-compat.test.ts`

**Interfaces:**
- Produces: `EnrichOptions.channel?: 'email' | 'sms'` (absent means `'email'`); `buildUserMessage(subject: string, bodyText: string, candidateLinks: CandidateLink[], channel?: 'email' | 'sms'): string`; `buildSystemPrompt(options)` honours `options.channel`. Both providers pass `options?.channel` through.

- [ ] **Step 1: Write failing tests.** `buildSystemPrompt({})` equals `buildSystemPrompt({ channel: 'email' })` and both equal the current text (keep the existing assertions untouched). `buildSystemPrompt({ channel: 'sms' })` opens with "text message analysis assistant", contains the same 17 category lines, and with `extractOtp: true` its OTP rule says "message" where the email rule says "email". `buildUserMessage('', 'hello', [], 'sms')` has no `Subject:` line and starts with `Message:`; the email form is unchanged. Each provider test: `enrich('', 'body', [], { channel: 'sms' })` sends an SMS system prompt.
- [ ] **Step 2: Run** `npm run test -- lib/llm`. Expected: FAIL on the new cases only.
- [ ] **Step 3: Implement.** One shared body; derive the noun ("email" / "text message") and the OTP-rule wording from `channel`; keep every email string byte-identical.
- [ ] **Step 4: Run** `npm run test -- lib/llm`. Expected: PASS, email tests unmodified.
- [ ] **Step 5: Commit** (the four source files and tests): `feat(llm): channel-aware prompt for SMS (#146)`.

### Task 3: `enrichPhoneMessage`

**Files:**
- Modify: `lib/llm/enrichment.ts`
- Test: `lib/llm/__tests__/enrichment-phone.test.ts` (new, modelled on `enrichment.test.ts`), existing `enrichment.test.ts` untouched

**Interfaces:**
- Consumes: Task 1 columns, Task 2 `channel` option.
- Produces: `enrichPhoneMessage(messageId: string): Promise<boolean>`, same contract as `enrichMessage` (never throws; `true` = settled, `false` = transient failure). Internally share the plan gate, idempotency, quota consume/refund, candidate-link sanitising, OTP guardrails and persistence with the email flow through whatever seam you choose; `enrichMessage`'s signature and behaviour are unchanged. Span stays `llm.enrich_message` with a `programmableinbox.channel` attribute (`email` | `sms`).

- [ ] **Step 1: Write failing tests** against the same mocking style as `enrichment.test.ts`: (a) no provider → `true`, no provider call; (b) `plan.limits.llmEnrichment` false → `true`, no quota consumed; (c) `categories.length > 0` → `true`, nothing consumed; (d) quota not allowed → `true`; (e) success: provider called with subject `''`, `channel: 'sms'`, the body, writes `categories` and `metadata: { links, timestamps }` to `phoneMessage`; (f) the OTP is requested only when `extractedOtp` is null, and stored only when `Security` is among the categories and `acceptLlmOtp` passes, via a transaction that also guards `extractedOtp: null`; a code-less answer stores nothing and still settles; (g) provider returns no categories → quota refunded, returns `false`; (h) provider throws → refunded, `false`; (i) empty `body` → `true`, **no provider call, no quota consumed**; (j) a candidate link `https://x.example/a?token=SECRET#f` reaches the provider without `?token=SECRET#f`; (k) a message with `deletedAt` set → `true`, no work; (l) a row whose `extractedOtp` is already set (`'482913'`) makes the provider be called with `extractOtp: false`; a row with it null (the hyphen-prefixed and bare shapes) calls it with `extractOtp: true`, and an answer of `482913` with `Security` and good evidence is stored while the same answer without `Security` is not.
- [ ] **Step 2: Run** `npm run test -- lib/llm/__tests__/enrichment-phone.test.ts`. Expected: FAIL (`enrichPhoneMessage` not exported).
- [ ] **Step 3: Implement** the refactor and the new export. Keep the email file's logging text where it is not channel-specific.
- [ ] **Step 4: Run** `npm run test -- lib/llm`. Expected: PASS including the untouched email suite.
- [ ] **Step 5: Commit**: `feat(llm): enrich phone messages with the email guardrails (#146)`.

### Task 4: SMS enrichment queue and worker

**Files:**
- Create: `lib/sms/enrichment-queue.ts`, `lib/sms/enrichment-worker.ts`
- Modify: `lib/instrumentation.ts`, and the shutdown site that calls `closeQueueConnections` / `closeEmailWebhookWorker` (`grep closeEmailWebhookWorker`)
- Test: `lib/sms/__tests__/enrichment-queue.test.ts`, `lib/sms/__tests__/enrichment-worker.test.ts`, `lib/__tests__/instrumentation*.test.ts` if one exists for the bootstrap

**Interfaces:**
- Produces: `SMS_ENRICHMENT_QUEUE_NAME = 'sms-enrichment-jobs'`; `interface SmsEnrichmentJobData { phoneMessageId: string }`; `enqueueSmsEnrichment(phoneMessageId: string): Promise<void>` (adds with `jobId: phoneMessageId`, `attempts: WEBHOOK_QUEUE_CONFIG.maxAttempts`, exponential backoff from 1000 ms, `removeOnComplete: true`, `removeOnFail: true` so a finished job's id never blocks a later re-enqueue); `closeSmsEnrichmentQueue(): Promise<void>`; `startSmsEnrichmentWorker(): Promise<void>`; `closeSmsEnrichmentWorker(): Promise<void>`; `processSmsEnrichmentJob(job: Job<SmsEnrichmentJobData>): Promise<void>`. Reuse `getRedisClient` / `buildRedisOptions` from `lib/webhooks/queue.ts`; the worker takes its own connection.
- Consumes: `enrichPhoneMessage` (Task 3).

- [ ] **Step 1: Write failing tests.** Queue: `enqueueSmsEnrichment('m1')` calls `queue.add` with `jobId: 'm1'` and the attempts/backoff/removal options above. Worker `processSmsEnrichmentJob`: skips a missing, soft-deleted or already-`enrichedAt` message without calling enrichment; on settled enrichment writes `enrichedAt`; on an unsettled result **throws** so BullMQ retries with backoff (this differs from email's worker, whose job completes unsettled); logs at `error` on the final attempt (`attemptsMade + 1 >= attempts`) without writing a dead-letter row. Bootstrap: with `asyncProcessingEnabled` and SMS enabled, `register()` starts both workers; with SMS disabled only the email worker starts.
- [ ] **Step 2: Run** `npm run test -- lib/sms/__tests__/enrichment-queue.test.ts lib/sms/__tests__/enrichment-worker.test.ts`. Expected: FAIL (modules missing).
- [ ] **Step 3: Implement** both modules, the bootstrap line (read SMS enablement through `lib/config`, never `process.env`), and shutdown.
- [ ] **Step 4: Run** `npm run test -- lib/sms lib/webhooks`. Expected: PASS.
- [ ] **Step 5: Commit**: `feat(sms): enrichment queue and worker (#146)`.

### Task 5: Wire the webhook

**Files:**
- Create: `lib/sms/schedule-enrichment.ts`
- Modify: `app/api/webhooks/sms/route.ts`
- Test: `lib/sms/__tests__/schedule-enrichment.test.ts`, `test/integration/sms-webhook-route.integration.test.ts`

**Interfaces:**
- Consumes: `IngestResult` (Task 1), `enqueueSmsEnrichment` (Task 4), `enrichPhoneMessage` (Task 3).
- Produces: `scheduleSmsEnrichment(messageId: string): Promise<void>` — async flag on: await `enqueueSmsEnrichment`, catching and logging a failure at `error` (never throws); flag off: `after(async () => { settled = await enrichPhoneMessage(id); if (settled) set enrichedAt })` from `next/server`, errors logged not thrown.

- [ ] **Step 1: Write failing tests.** Unit: async on → enqueue called once, a rejecting enqueue is swallowed and logged; async off → nothing runs before the response, the `after` callback enriches and marks `enrichedAt` only when settled. Route integration (mock `next/server`'s `after` to capture the callback, since it throws outside a request scope): a stored text answers 200 empty TwiML and schedules once; a `duplicate` of a row with `enrichedAt` null schedules; a duplicate of an enriched row does not; `no-inbox` and `dropped` never schedule; a failing enqueue still answers 200; **two re-deliveries of one unenriched sid produce a single `queue.add` call pair with the same `jobId`** (Review Focus 1).
- [ ] **Step 2: Run** `npm run test -- lib/sms/__tests__/schedule-enrichment.test.ts` and `npx vitest run -c vitest.integration.config.ts test/integration/sms-webhook-route.integration.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** the helper and call it from the route when `needsEnrichment && messageId`, after storing and before building the TwiML response. Status codes for every outcome are unchanged.
- [ ] **Step 4: Run** both again plus `npm run test -- lib/__tests__/route-guards.test.ts`. Expected: PASS.
- [ ] **Step 5: Commit**: `feat(sms): enqueue enrichment from the inbound webhook (#146)`.

### Task 6: Surface categories and metadata

**Files:**
- Modify: `lib/services/phone-message.ts` (`PhoneMessageRow`, `MESSAGE_SELECT`, the raw thread SQL), `lib/serializers/app/phone-message.ts`, `lib/api/phones.api.ts`
- Test: `test/integration/phone-message-routes.integration.test.ts` (including its exact-key-set test)

**Interfaces:**
- Produces: `PhoneMessage` and `PhoneThread` in `lib/api/phones.api.ts` gain `categories: string[]` and `metadata: { links: ClassifiedLink[]; timestamps: string[] } | null`; both appear on thread rows and thread messages. `enrichedAt` is not published.

- [ ] **Step 1: Write failing tests.** A stored message with `categories ['Security']` and `metadata { links: [...], timestamps: [] }` appears with both fields in the threads response (on the head row) and the thread-messages response; the response key set is exactly the old set plus `categories` and `metadata` (update the existing key-set test).
- [ ] **Step 2: Run** `npx vitest run -c vitest.integration.config.ts test/integration/phone-message-routes.integration.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** Add `"categories", "metadata"` to the `heads` CTE select list and `categories: true, metadata: true` to `MESSAGE_SELECT`; extend the row type, serializer and client types.
- [ ] **Step 4: Run** that file and `npm run test -- lib/services lib/serializers`. Expected: PASS.
- [ ] **Step 5: Commit**: `feat(sms): publish categories and link metadata to the dashboard (#146)`.

### Task 7: Phone inbox UI

**Files:**
- Create: `lib/enrichment-display.ts`, `components/phone-enrichment-panel.tsx`
- Modify: `app/emails/[id]/page.tsx` (imports only), `app/phones/[id]/page.tsx`
- Test: `lib/__tests__/enrichment-display.test.ts`, `app/phones/[id]/__tests__/page.test.tsx`, existing `app/emails/**` tests untouched

**Interfaces:**
- Produces: `categoryBadgeClassName(category: string): string` and `hasMetadataContent(metadata: unknown): boolean`, moved verbatim from `app/emails/[id]/page.tsx` (including the category colour constants they use); `PhoneEnrichmentPanel({ message }: { message: PhoneMessage })` rendering Categories, OTP with copy, and Metadata (links), or `null` when the message has none of them.

- [ ] **Step 1: Write failing tests.** Helpers: the same inputs give the same class names and booleans as the email page does today. Page (MSW): a thread row shows up to three category badges of its head message; opening a thread selects its newest message by default and the panel (visible at `lg`) lists its categories, shows the code with a copy button that writes it to the clipboard, and lists its links; clicking an older bubble moves the panel to that message and marks the bubble selected (`aria-pressed="true"`); a message with no enrichment renders no panel and no empty headings; a thread whose messages carry no categories renders no badges.
- [ ] **Step 2: Run** `npm run test -- --project ui lib/__tests__/enrichment-display.test.ts "app/phones/[id]"`. Expected: FAIL.
- [ ] **Step 3: Implement.** Move the two helpers and re-import them in the email page with no other change to it; add the badges, the selection state (reset on opening another thread and on refresh, defaulting to the newest message) and the panel to the phones page.
- [ ] **Step 4: Run** `npm run test -- --project ui app/emails app/phones lib/__tests__/enrichment-display.test.ts`. Expected: PASS, email tests untouched.
- [ ] **Step 5: Commit**: `feat(sms): enrichment panel and category badges on the phone inbox (#146)`.

### Task 8: Docs and full verification

**Files:**
- Modify: `CLAUDE.md` (a short "SMS enrichment (issue #146)" subsection after "Phone inbox UI (issue #143)": regex at ingest on every plan, queue and `after()` modes, shared `llm.enrichments`, the Known gap and #193, the failed-enqueue ruling, short-code behaviour pinned), and the `PhoneMessage` note in "Inbound SMS (issue #142)" that says `extractedOtp` is a column only.

- [ ] **Step 1: Edit the docs.**
- [ ] **Step 2: Run** `npm run test`, `npm run test:integration`, `npm run lint`, `npm run build`. Expected: all pass; record counts for the PR body.
- [ ] **Step 3: Verify the migration against the Prisma schema:** create a scratch database, apply all migrations, then run `npx prisma migrate diff` from that database to `prisma/schema.prisma` the way the #141 note in `CLAUDE.md` describes; expected: no diff. Check the flags with `npx prisma migrate diff --help` first.
- [ ] **Step 4: Commit** `CLAUDE.md`: `docs(sms): SMS enrichment notes (#146)`.
