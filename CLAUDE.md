# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## 🔒 Git Worktree Requirement

**ALL agentic coding (agents writing code) MUST use git worktrees.**

- **For you**: Before dispatching agents to write code, ensure they use `superpowers:using-git-worktrees` to create an isolated worktree
- **For agents**: Always start by creating a git worktree. Never code on main/master or shared branches
- **Workflow**: Create worktree → implement → test → finish with `superpowers:finishing-a-development-branch` (merge, PR, or keep)

This prevents concurrent work from interfering and keeps the git history clean.

## ✅ Pre-PR Testing Requirement

**ALWAYS run the full test suite before creating a PR.**

```bash
npm run test  # Must pass all tests before PR creation
```

- **Full suite**: `npm run test` — runs all tests across all test projects (UI, Node, etc.)
- **Specific suite**: `npm run test -- lib/commercial` — test a specific directory
- **Watch mode**: `npm run test:watch` — for development iteration

**PR criteria**:
- ✅ All tests passing (334+ tests in suite)
- ✅ No unexpected test failures introduced
- ✅ Test count should not decrease unless tests are intentionally removed

This prevents broken code from reaching review and saves iteration time.

## Commands

```bash
npm run dev          # Next.js dev server on Turbopack (port 4000)
npm run build        # Production build via Webpack (see Build System below)
npm run start        # Production server (port 4000)
npm run lint         # ESLint
npm run test         # Vitest (run once, runs all test projects)
npm run test:watch   # Vitest watch mode
npx vitest run --project ui components/__tests__/emails-list.test.tsx   # Single UI test file
npx vitest run --project node lib/__tests__/logger.test.ts              # Single Node test file
npx prisma migrate dev      # Apply migrations + regen client to lib/generated/prisma
npx prisma db seed          # Seed via prisma/seed.ts (creates test@example.com / password123)
npm audit fix        # Fix non-breaking security vulnerabilities
```

`repo-info.md` exists but is gitignored and stale — don't trust it.

## Build System

- **Dev**: Turbopack for fast iteration (`npm run dev`)
- **Prod**: Webpack for stability (`npm run build --webpack`), configured to mark `thread-stream` as external
- **Reason**: Pino's thread-stream dependency includes non-code artifacts (shell scripts, test files, LICENSE) that Turbopack cannot parse; webpack handles this via externals configuration

## Logging

Production-ready structured logging via **Pino v10** (`lib/logger.ts`):

- **API**: Direct method calls — `logger.error({ error }, 'message')` (not `logger().error()`)
- **Config**: `lib/logger.config.ts` returns dev config (colorized via pino-pretty) or prod (JSON for log aggregators)
- **Environment**: `LOG_LEVEL` env var (valid: `trace`, `debug`, `info`, `warn`, `error`, `fatal`, `silent`); unset means `debug` (dev) or `info` (prod). An *invalid* value is rejected by `lib/config` rather than warned about and ignored
- **Error serialization**: Both `err` and `error` keys use Pino's error serializer for consistent stack traces
- **Singleton**: Lazy-loaded via Proxy pattern in `lib/logger.ts` — module load has zero overhead
- **Route instrumentation**: API routes use `logger.error({ error }, 'message')` on failures; use `logger.info()` for success logging with context

## Configuration (`lib/config/`)

**`lib/config/` is the only place `process.env` is read.** An ESLint rule and `lib/config/__tests__/no-raw-env.test.ts` both enforce that; the allowlist is `lib/config/**`, `prisma.config.ts`, `prisma/seed.ts`, `next.config.mjs`, `instrumentation.ts`, the vitest configs, and test files. `prisma.config.ts` and `prisma/seed.ts` are exempt because they run outside Next, under the Prisma CLI and `tsx`, and must not pull in `server-only` or the app's module graph.

| File | Role |
|---|---|
| `schema.ts` | One zod schema per domain, plus the `DOMAIN_SCHEMAS` registry. `vars` there is the authoritative variable list — the env slice, the `assertConfig()` report and the `.env.example` coverage test all derive from it. |
| `index.ts` | `server-only`. The lazy, memoized `config` object and `ConfigError`. |
| `assert.ts` | `assertConfig()` — validates every domain and reports all failures at once. |
| `client.ts` | `NEXT_PUBLIC_*` only. The one config module a client component may import. |
| `secret.ts` / `primitives.ts` | The `Secret` box; the shared boolean/int/URL coercions. |

Four properties are load-bearing:

- **Accessors are lazy and memoized per domain.** Nothing parses at module load, because `next build` evaluates every module with no secrets present. Each domain parses once per process, so a later `process.env` mutation cannot reintroduce an unvalidated value — which also means **rotating a secret takes effect on restart, not on the next call**. Memoizing per domain rather than globally keeps a broken `LLM_PROVIDER` from failing an unrelated database read.
- **Set-but-invalid always throws.** Unset + a default → the default; unset + required → throw; **set but malformed → throw, never a silent fallback**. `WEBHOOK_QUEUE_MAX_ATTEMPTS=abc` stops the server instead of quietly becoming `4`. Blank (`FOO=`) counts as unset, not as invalid.
- **`assertConfig()` runs at boot**, from the root `instrumentation.ts`, so a misconfigured deployment gets one aggregated report naming every offending variable instead of failing one crash at a time.
- **Secrets are boxed.** `config.auth.jwtSecret` is a `Secret`, not a string: `toString`, `toJSON` (what Pino uses) and `util.inspect` (what `console.log` uses) all render `[redacted]`, and the value is reachable only via `.reveal()`. Validation errors print the variable name and the constraint, never the value.

`instrumentation.ts` at the repo root is the real Next.js hook. `lib/instrumentation.ts` was orphaned before this — Next only loads the hook from the project root or `src/`, so the webhook worker bootstrap that lived there had never run.

## Required env vars (`.env`)

**Required:** `DATABASE_URL`, `AUTH_JWT_SECRET`, `RESEND_WEBHOOK_SECRET`, `RESEND_API_KEY`, `AUTH_EMAIL_FROM`, `AUTH_EMAIL_FROM_NAME`, `EMAIL_INBOX_ALLOWED_DOMAINS`.

**Optional, with defaults:** `LOG_LEVEL` (debug in dev, info in prod), `ASYNC_WEBHOOK_PROCESSING_ENABLED` (false), `WEBHOOK_QUEUE_MAX_ATTEMPTS` (4), `WEBHOOK_QUEUE_CONCURRENCY_PER_INBOX` (5), `COMMERCIAL_ENABLED` (false), `WEBHOOK_EGRESS_ALLOW_PRIVATE_NETWORK` (false), `WEBHOOK_EGRESS_ALLOWED_HOSTS`, `HEALTHZ_DETAIL_SECRET`, `AUTOMATION_SWEEPER_SECRET`, `LLM_PROVIDER` / `LLM_API_KEY` / `LLM_MODEL` / `LLM_BASE_URL`, `EMAIL_VERIFICATION_ENABLED` (false), `EMAIL_VERIFICATION_TOKEN_TTL_MINUTES` (30), `AUTH_PASSWORD_RESET_TOKEN_TTL_MINUTES` (30), `MCP_ENABLED` (false), `MCP_ALLOWED_ORIGINS` (empty), `MCP_RATE_LIMIT_MAX_REQUESTS` (120), `MCP_RATE_LIMIT_WINDOW_SECONDS` (60), `OBSERVABILITY_ENABLED` (false), `SMS_ENABLED` (false), and the `AUTH_RATE_LIMIT_*` / `AUTH_LOCKOUT_*` / `RATE_LIMIT_*` / `AUTH_TRUSTED_PROXY_COUNT` family (see *Auth rate limiting* below).

**Conditionally required:** `REDIS_URL` has **no default** and is required whenever `ASYNC_WEBHOOK_PROCESSING_ENABLED=true` **or** `AUTH_RATE_LIMIT_ENABLED` is on (it defaults to on) — `assertConfig()` refuses to start without it, naming both reasons. A `redis://localhost:6379` fallback was removed deliberately: on a host where the variable was left unset it silently dialled a Redis that either did not exist, or belonged to another service on the same box, so two deployments shared a queue and a rate limiter. `config.redis.url` is therefore `string | null`, and every path that needs a connection goes through `requireRedisUrl()`, which throws naming the variable.

`EMAIL_LINK_SIGNING_SECRET` and `APP_BASE_URL` follow the same pattern: both `null` by default, both required whenever `EMAIL_VERIFICATION_ENABLED=true`, both asserted at boot, and both reached through `requireEmailVerification()`. `APP_BASE_URL` is operator configuration rather than the request's `Host` header on purpose — deriving the link origin from the request hands anyone who controls `Host` (or `X-Forwarded-Host`, behind a proxy that forwards it unvalidated) the domain that appears in the victim's email.

**SMS (epic #139, receive-only).** `SMS_ENABLED` (default `false`) gates it, and `TWILIO_ACCOUNT_SID` (must be an `AC…` account SID — API keys `SK…` are rejected) and `TWILIO_AUTH_TOKEN` (a `Secret`) are required, with `APP_BASE_URL`, whenever it is `true`. The `APP_BASE_URL` requirement lives in `assertConfig()` rather than the `sms` schema because that variable belongs to the `emailVerification` domain; the Twilio webhook URL is built from it and never from `Host`, for the same reason as emailed links. The same three variables serve hosted (one platform account, no subaccounts) and self-hosted deployments — the modes differ in plan quota, not credential resolution. Credentials set while `SMS_ENABLED=false` are inert: `requireSms()` throws `ConfigError` naming `SMS_ENABLED`. SMS code lives in `lib/sms/`, not `ee/`, since self-hosted must have it. `getTwilio()` (`lib/sms/twilio-client.ts`) builds the client lazily on first use, never at module load; callers should go through `callTwilio(fn)`, which rethrows any failure as an `SmsProviderError` (`kind`: `auth`, `invalid-request`, `not-found`, `rate-limited`, `unavailable`, `unknown`) with the account SID and auth token redacted from the message and no `cause` kept.

`EMAIL_LINK_SIGNING_SECRET` was renamed from `EMAIL_VERIFICATION_SECRET` and signs **every** emailed link — verification and password reset both — not just verification. The rename is breaking and has no fallback: a deployment still setting `EMAIL_VERIFICATION_SECRET` fails `assertConfig()` at boot naming `EMAIL_LINK_SIGNING_SECRET`, rather than silently starting with signing disabled. `EMAIL_VERIFICATION_TOKEN_TTL_MINUTES` and `AUTH_PASSWORD_RESET_TOKEN_TTL_MINUTES` are both whole minutes, default 30, validated by `assertConfig()` — a duration string like `30m` fails at boot rather than being coerced. The verification TTL was previously a hardcoded 24-hour constant with no env var at all, so on an upgraded deployment that leaves it unset, the window is now 30 minutes, not 24 hours — a real behavior change, not just a config rename.

`.env.example` documents all of them with their formats, and a test fails if the schema and that file drift apart.

**`NEXT_PUBLIC_API_MODE` is not required.** It is validated in `lib/config/client.ts` as `local | external` and is currently informational — `lib/api-client.ts` always builds a same-origin base URL, so nothing branches on it. It is kept rather than deleted because every deployed environment already sets it, and validating it makes a typo visible.

**`AUTH_JWT_SECRET` has no fallback and never should.** `getJwtSecret()` in `lib/auth-server.ts` resolves it through `config.auth`, which throws when it is unset, blank, or under 16 characters — so `signToken`/`verifyToken` fail closed instead of signing with a guessable value. It is resolved per call rather than captured at module load, because every protected route imports `lib/auth-server` and `next build` evaluates those modules with no secrets in the environment; a module-scope assertion would break the build rather than the misconfigured deployment. Generate one with `openssl rand -base64 32`; rotating it invalidates every issued session and requires a restart to take effect.

**`DATABASE_URL` must carry `options=-c%20timezone%3DUTC`.** This is now enforced: the `db` schema parses the URL, reads its `options` parameter and requires a UTC session timezone, so a connection string without one fails at boot. The check is semantic rather than a substring match, because `URLSearchParams` serialises the space as `+` (`options=-c+timezone%3DUTC`) and that is the same option. Prisma sends timestamps as naive strings, so Postgres interprets them in the *session* timezone before storing them in `timestamptz` columns. A non-UTC session (a Mac inheriting `America/New_York`, say) stores every timestamp shifted by the local offset. Prisma reverses the shift on read, so the ORM looks correct while raw SQL sees the wrong instant — which silently broke the grouped-threads cursor pagination in `app/api/v1/emailInbox/[id]/messages/grouped-query.ts`. The deployed container also pins `timezone = 'UTC'` in `deploy/postgres/postgresql.conf`; the connection option is what covers local dev.

**`EMAIL_INBOX_ALLOWED_DOMAINS` is required and asserted at boot.** A comma-separated list of the domains an inbox may be created at, parsed by the `emailInbox` schema in `lib/config/schema.ts` into a validated, de-duplicated `string[]`. Every entry must be verified in Resend *and* have its inbound route pointed at `POST /api/webhooks/email`: mail only ever reaches us for those domains, so an inbox anywhere else is unroutable by construction — created, listed, looking live in the UI, and unable to receive a single message. `assertConfig()` refuses to start without at least one valid entry, so a misconfigured deployment fails loudly at boot rather than serving a creation form that cannot work. Matching is exact — `pibx.dev` does not admit `evil.pibx.dev`. Reaches the browser as `config.emailInboxDomains` on `GET /api/app/auth/me` (see Client-visible config below), never as a `NEXT_PUBLIC_*` var, which would need a rebuild rather than a restart to change.

`OTEL_EXPORTER_OTLP_ENDPOINT`, `OTEL_EXPORTER_OTLP_HEADERS`, and `OTEL_SERVICE_NAME` follow the same conditional-requirement pattern as `EMAIL_LINK_SIGNING_SECRET`/`APP_BASE_URL`: `null`/default by default, and the first two are required and asserted at boot whenever `OBSERVABILITY_ENABLED=true`. `ee/observability/init.ts` never reads the endpoint or headers *values* back out of `config` — those two are read directly from `process.env` by the OTel exporters, so `config.observability`'s role for them is purely boot-time validation. `OTEL_SERVICE_NAME` is the exception: `config.observability.serviceName` (defaulted to `programmableinbox`) is read back out of `config` and passed explicitly to both `registerOTel()` and the log transport's `resourceAttributes`, so it has a real runtime role, not just a validation one.

## Architecture

This is a Next.js 16 App Router app that is **both** the frontend and the API — there is no separate backend. UI pages and `/api/*` route handlers live in the same `app/` tree.

### Request flow

Browser → `lib/api-client.ts` → `/api/app/...` Next.js route handler → `withUser` → service layer → Prisma → PostgreSQL.

- Base URL is built at runtime as `window.location.origin + '/api'` (see `lib/api-client.ts:6`). There is no `NEXT_PUBLIC_API_BASE_URL`.
- `NEXT_PUBLIC_API_MODE` is validated in `lib/config/client.ts` but nothing branches on it — the client always hits same-origin `/api`. See the note under *Required env vars*.

### Auth (httpOnly session cookie for the dashboard; API keys still use a header)

- **Client**: the dashboard session is a JWT carried in an httpOnly, `Secure`, `SameSite=Strict` cookie (`SESSION_COOKIE_NAME` in `lib/auth-server.ts`) — never in `localStorage` and never attached by client JS. `login`/`register` set it via `setSessionCookie()`; `apiClient` sends it automatically because every request goes out with `credentials: 'include'`. On a 401 the client redirects to `/auth/login` unless already on an auth page — there is no client-held token to clear, since the browser (not `apiClient`) owns the cookie. `POST /api/app/auth/logout` (`withUser`, `allowUnverified: true`) clears the cookie server-side; both `user-menu.tsx` and `verify-email-notice.tsx` `await` it before navigating, in a `try/finally`, so a failed logout request still ends in a full navigation to `/auth/login` rather than stranding the user on the current page.
- **Server**: route handlers do not authenticate themselves. Each is wrapped in one of three tagged wrappers from `lib/auth/with-auth.ts`, which resolves the credential and passes a principal in:
  - `withUser` — session cookie only, via `resolveUserPrincipalFromToken`. An API key is rejected without a lookup.
  - `withApiKey({ scopes })` — API key only (`Authorization: Bearer sk_live_...`), via `resolveApiKeyPrincipal`. A session cookie is rejected without verification, and the declared scopes are checked before the handler runs.
  - `withPublic` — no authentication, and no behavior. It marks intent so "deliberately open" is distinguishable from "someone forgot the wrapper".
- **Credential type is decided by which channel it arrives on (cookie vs. `Authorization` header), not by trying one and falling back to the other.** The superseded `resolveAuthContext` verified a JWT first and fell back to an API-key lookup on the same header value — the RFC 8725 §2.8 Cross-JWT Confusion class. Session and API-key credentials now travel in different places entirely, which forecloses that confusion at the transport level rather than by pattern-matching the string.
- **`POST /api/app/auth/login` and `POST /api/app/auth/register` require `Content-Type: application/json`** (415 otherwise), checked before `request.json()` runs. `text/plain` is one of the three CORS-safelisted content types, so without this check a cross-origin page could POST credentials as a browser "simple request" — no preflight — and have the resulting `Set-Cookie` silently accepted by the victim's browser (`SameSite=Strict` governs when a cookie is later *sent*, not whether the browser may *store* one set by a request it made itself with `credentials: 'include'`). Requiring the header forces a real preflight for any cross-origin caller.
- `getAuthenticatedUser` survives for `/api/app/auth/me` only, inside `withUser`, because `formatUserResponse` needs the organization relation the principal resolver deliberately does not load.
- `proxy.ts` (Next.js 16 convention, replaces old `middleware.ts`) excludes `/api` from its matcher and only does pass-through for public pages — **all real auth enforcement is per-route via the wrappers**, not at the proxy level.
- `<AuthGuard>` (in `app/layout.tsx`) is the client-side gate that redirects unauthenticated users to `/auth/login`. `<AuthProvider>` calls `/api/app/auth/me` once on mount and shares the user via `useAuth()` — don't fetch the user yourself, use the context.
- **Public routes**: `/auth/*`, `/api-docs` (Swagger docs), and `/api/app/auth/{login,register}` are accessible without authentication. The page list is `PUBLIC_ROUTES` in `lib/auth/public-routes.ts` — one array, read by `AuthGuard` (the gate), `AuthProvider` and `proxy.ts`. It was three hand-maintained copies, and they had already drifted: both password-reset pages shipped in none of them, so the one page a user who cannot log in would visit redirected them to the login page. `AuthProvider` matches the derived `SESSION_FETCH_SKIPPED_ROUTES` instead — the same list minus `/auth/verify`, which needs its session resolved. A test asserts every directory under `app/auth/` is covered, since consolidating stops the copies drifting but not a new page being added to none of them.

### Auth rate limiting and lockout (issue #42)

`lib/security/rate-limit.ts` throttles `POST /api/app/auth/{login,register}`. Sliding-window *counter* (`estimate = prev × (1 − elapsed/window) + curr`), not a fixed window — a fixed window lets an attacker spend a full budget either side of a boundary for 2× the intended rate. The counter is incremented unconditionally inside one `MULTI` (`INCR`, `PEXPIRE`, `GET prev`), so there is no read-modify-write to race, and rejected attempts count too. Every reply in the `MULTI` is checked, not just the `INCR`: a failed `PEXPIRE` or `GET` makes the limiter *under*-count, which is the direction that must not fail silently.

Defaults: login 20/5min per IP and 10/15min per account; register 10/hour per IP and 5/hour per address; lockout after 5 consecutive failures for 1m doubling to a 15m cap, failure counter TTL 1h. All env-overridable — see `.env.example`.

**Three distinct "no answer from Redis" states, deliberately not collapsed:**

| State | Trigger | Behavior |
|---|---|---|
| Disabled | `AUTH_RATE_LIMIT_ENABLED=false` | No client, no commands, no per-request logging. `degraded` is false — off by policy is not a malfunction. |
| Unconfigured | limiter on, `REDIS_URL` unset | **Never reaches runtime.** `assertConfig()` refuses to boot. |
| Unreachable | configured but down/slow | Bounded by `RATE_LIMIT_TIMEOUT_MS` (250ms) with `enableOfflineQueue: false`, so it is an immediate rejection rather than a hang. `RATE_LIMIT_FAIL_MODE=open` (default) allows and flags `degraded`; `closed` returns 429. |

Refusing to boot is the load-bearing part. An unbacked limiter allows every request and says so only in a log line, so *"auth rate limiting is off"* has to be a decision someone wrote down rather than a variable someone forgot. Fail-open is the runtime default because a Redis outage would otherwise become a full authentication outage, including for the operators who need to log in to fix it.

**Per-account limits report; they do not deny.** The per-IP limit rejects early, before bcrypt — that is the control that caps CPU. The per-account limit and the lockout are consumed up front but the password is still verified, and a *correct* password logs in and clears the lock; only a wrong one gets the 429. Anything keyed on the submitted address is otherwise a weapon aimed at its owner: anyone who knows your email could spend ~1 request per 90 seconds from a single host and keep you permanently unable to log in, and unlike the lockout (capped at 15 minutes) that denial had no ceiling, because the sliding window never decays under sustained pressure.

**`X-Forwarded-For` trust model.** Caddy is the only public ingress (`deploy/docker-compose.yml` publishes ports on `caddy` alone; `app` is internal-only) and its `reverse_proxy` *appends* the TCP peer to any inbound XFF. The chain is therefore `[...client-forged..., real IP]` and we take the entry at `length − AUTH_TRUSTED_PROXY_COUNT` — **rightmost by default, never `split(',')[0]`**, which anyone could forge to mint a fresh budget per request. Set `AUTH_TRUSTED_PROXY_COUNT=2` for a CDN in front of Caddy. IPv6 buckets by /64 (with `::` expanded first), since end users routinely get a whole /64.

When no trustworthy address can be derived — header absent, chain shorter than the declared hop count, or `AUTH_TRUSTED_PROXY_COUNT=0` — `getClientIp` returns `null` and **per-IP limiting is skipped**, with a throttled warning. It does *not* fall back to a shared `unknown` bucket: that would put every user of a proxy-less deployment (or `npm run dev`) into one 20-per-5-minutes login budget, which is a self-inflicted auth outage rather than a conservative default. Per-account limiting and lockout are unaffected. `X-Real-IP` is deliberately not a fallback — if XFF is absent there is no evidence a trusted proxy was involved, so it is exactly as forgeable.

**Enumeration safety.** One message for every throttled outcome (`Too many login attempts. Please try again later.`), so a 429 carries no signal about account existence; per-account limits and failure counters key on the **submitted** address (SHA-256 bucketed, so no PII in Redis) and are recorded for unknown addresses too, otherwise lockout itself becomes the oracle. A test asserts the throttled response is identical for a real vs. non-existent account. Login compares against a dummy cost-10 hash when no user matches, fixing a pre-existing timing oracle where the bcrypt round was skipped entirely.

`/api/healthz` reports limiter state (`rate_limit.state`) in its authenticated detail block. It is **passive** — derived from what real requests experienced, not a probe — and a degraded limiter does not fail the health check, since fail-open means logins still work and a 503 would pull a working instance out of its load balancer.

`lib/automations/replay-rate-limit.ts` (issue #40) is a second, narrower limiter with its own connection. The two should be unified onto this module.

### Response envelope (load-bearing)

All API routes use `lib/api-helpers.ts`:
- `jsonSuccess(data, status)` → `{ data }`
- `jsonError(message, status)` → `{ message }`

`lib/api-client.ts:147` unwraps `data.data` automatically. **If you write a route that returns a bare object instead of using `jsonSuccess`, the client will silently get the wrong shape.**

### Multi-tenancy model

Every resource (EmailInbox, PhoneInbox, ApiKey, Webhook, EmailMessage) is scoped to an `Organization` via `organizationId`, and a user accesses orgs through `Membership`.

Handlers never query with a principal. They convert it into one of two scope types from `lib/services/scope.ts` and pass only that to the service layer, which therefore cannot branch on credential type:

- **`OrgScope` — who can SEE.** Organization-wide for both principal kinds: a user gets every organization they belong to, a key gets the one it is bound to. Produced by `toOrgScope(principal, requestedOrganizationId?)`, which is the single place the membership check happens. A route cannot narrow to an organization without being checked.
- **`OwnerScope` — who can CHANGE.** Creator-only, and deliberately a different type. Only a `UserPrincipal` can produce one (`toOwnerScope`), so **no API key can reach a mutating service** — enforced by the compiler, independently of which route tree the handler lives in. There is a type test for this in `lib/services/__tests__/scope.test-d.ts`.

Reads widened to organization-wide; mutation authority did not. A user therefore sees inboxes they cannot rename, delete or send from, which is why `serializeAppInbox` derives `isOwner` — the UI gates on it rather than rendering actions that 404.

### The four route trees

| Tree | Wrapper | Contents |
|---|---|---|
| `app/api/v1/**` | `withApiKey` | The published external API. **Read-only** — GET handlers only. |
| `app/api/app/**` | `withUser` (`withPublic` for `auth/login`, `auth/register`, `auth/verification/confirm`, `auth/password-reset/*`) | Everything the dashboard calls. |
| `app/api/webhooks/**` | `withPublic` | Provider ingest, which authenticates the *request* by HMAC rather than the caller. |
| `app/api/mcp` | `withApiKey({ scopes: [] })` | The MCP server (issue #104). One POST; scopes are enforced per tool, not per route. |

`lib/__tests__/route-guards.test.ts` enforces this structurally, by importing every route module and reading a non-enumerable symbol the wrappers attach. Source-text matching cannot answer "was this wrapped?" honestly; a symbol can only be present if the wrapper actually ran. The guards assert no mutating handler exists under `/api/v1`, each tree carries its expected wrapper (guard 8 covers `app/api/mcp`), no handler is untagged, and every documented OpenAPI path sits under `/api/v1`.

Serializers are hand-written allowlists (`lib/serializers/public/` for the external contract, `lib/serializers/app/` for the dashboard, `lib/serializers/mcp/` for the MCP surface) so a column added to the schema cannot publish itself. The public ones are snapshot-tested. Note the snapshots catch *additions*; they do not catch omitting a field a consumer already reads.

### API Key security architecture

API keys use **SHA-256 hashing** with scopes for fine-grained access control:

- **Storage**: `apiKey` field stores `null` (never store raw key); `keyHash` stores SHA-256 hash; `prefix` stores first 12 chars of raw key for display
- **Creation** (`POST /api/app/apiKeys`): Returns full `sk_live_*` prefixed key exactly once — user must copy/save it immediately. Under `app/`, not `v1/`: there is no `apiKeys` route in the v1 tree at all, so a key can only be minted from a dashboard session. Guard 1 is now an allowlist rather than an emptiness check — `/api/v1` may mutate only at `emailInbox` POST and `emailInbox/[id]` PATCH/DELETE, and guard 1b fails if any allowlisted handler stops existing. No collection-level DELETE: that would be a bulk destroy of every address an organization holds
- **Listing** (`GET /api/app/apiKeys`): Returns serialized response via `serializeApiKey()` which exposes only `prefix` (12-char identifier) and `scopes`, never the raw key or hash
- **Scopes**: exactly `email_inboxes:read`, `email_messages:read`, `email_inboxes:create`, `email_inboxes:update`, `email_inboxes:delete`, `sms_inboxes:read` and `sms_messages:read` — validated against `API_KEY_SCOPE_SET` on creation. Every scope names its domain because `PhoneInbox` already exists in the schema and an unprefixed `inboxes:read` would either widen silently or need renaming later. The two SMS scopes are read-only and are not in `DEFAULT_API_KEY_SCOPES` (see *SMS public API and MCP*). `messages:delete` was retired in `prisma/migrations/*_retire_messages_delete_scope`; the prefixes landed in `*_prefix_email_scopes`. `DEFAULT_API_KEY_SCOPES` is enumerated explicitly rather than spread from the list — that is now load-bearing rather than precautionary, since a spread would hand every new key the write scope.
- **The three mutating scopes are granular because they are not equally expensive to confuse.** Create and update are recoverable; delete is not. `deleteInbox` soft-deletes the inbox and its messages (F8) so the *data* survives, but `EmailInbox.email` is a plain unique index — not partial on `deletedAt IS NULL` — so the *address* is retired permanently, and there is no restore path in this codebase.
- **Three scope types keep them apart at compile time, not just at the route declaration.** `createInbox`/`updateInboxForWrite` take an `InboxWriteScope`; `deleteInbox` takes an `InboxDeleteScope`; `deleteMessage`/`setMessageStarred` keep `OwnerScope` and stay unreachable from any key. All three carry an optional `__scope` phantom field, without which they are structurally identical and freely interchangeable — `scope.test-d.ts` fails in four places if it is removed. Create and update deliberately *share* a type: confusing those two is recoverable, which is the whole basis for the split.
- **`toInboxWriteScope` and `toInboxDeleteScope` are thin wrappers over one private `resolveInboxScope`.** Same resolution, different result types. A boolean argument returning a union would put the decision back at the call site, which is what the types exist to avoid.
- **Pre-rename scopes are still accepted, for one release.** `LEGACY_SCOPE_ALIASES` maps `inboxes:read`/`messages:read` forward at the two comparison sites (`withApiKey`, and `authorize` in `lib/mcp/tools.ts`), because the migration and the deploy are not atomic and every request in that window would otherwise 403. The table is deliberately read-only — no legacy name resolves onto the write scope, since a rename must not be a privilege grant. Delete it and `resolveScope` one release after the migration has run.
- **Validation**: scope enforcement lives in the `withApiKey` wrapper, declared per route beside the HTTP method rather than inside the handler body

### Email verification at signup (issue #102)

Off unless `EMAIL_VERIFICATION_ENABLED=true`, in which case signup still returns a session token but **every `withUser` route returns 403 `Email verification required` until the address is proven** — a soft gate, not a login block.

- **The token is not a session token, by three independent barriers.** It is signed with `EMAIL_LINK_SIGNING_SECRET` (never `AUTH_JWT_SECRET`), carries `{ purpose: 'email_verify', userId, email }` where a session token carries only `{ userId }`, and `lib/auth/__tests__/verification-token.test.ts` asserts the boundary in both directions. `verifyToken` additionally rejects **any** payload carrying a `purpose` claim. This matters more than usual because a verification link travels by email — it lands in mail provider logs, corporate link scanners and browser history — so reintroducing the RFC 8725 §2.8 Cross-JWT Confusion class here would be strictly worse than the `resolveAuthContext` instance this repo already removed.
- **Stateless: no token table, no cleanup job.** The token is not revocable and a resend does not invalidate earlier links. Both are safe because redemption is idempotent and self-limiting — it grants exactly one transition, `emailVerified: false → true`, for one `(userId, email)` pair, and confers no session and no scope. Changing the address invalidates every outstanding link, because `confirm` compares the claim against the row.
- **`withUser` gained an opt-out, not an opt-in.** `withUser({ allowUnverified: true }, handler)` — verification is required by default, so a new route that never considered it fails closed. The allowlist is exactly `auth/me` (the gate screen is built from it) and `auth/verification/resend` (only an unverified user calls it); `auth/verification/confirm` is `withPublic`. Guard 7 in `lib/__tests__/route-guards.test.ts` pins that set by reading the flag off the wrapper's symbol, so a fourth route quietly opting out fails the suite.
- **`withApiKey` is deliberately not gated.** A key can only be minted from the dashboard, which is behind the gate, so an unverified user cannot obtain one — and every pre-existing key belongs to a grandfathered user. Checking would cost a `User` lookup per external request to enforce an unreachable state.
- **Existing users are grandfathered** by `prisma/migrations/*_email_verification`, which sets `emailVerified = true` for every row. Without it, flipping the flag on locks out the entire current userbase at once. The backfill runs regardless of the flag's value, which is safe because nothing but the serializer reads the column while the feature is off. Accepted trade-off: never-proven addresses are now marked proven.
- **A send failure never fails the signup.** The account is already committed, so a 500 would leave the user with an account they believe does not exist. It logs at `error`, leaves `verificationEmailSentAt` unset, and the gate screen's Resend button is the recovery path. Resend is throttled by `RESEND_COOLDOWN_SECONDS` against the `verificationEmailSentAt` column rather than an in-process map — the app runs as more than one container, and an in-memory throttle is defeated by round-robin and resets on every deploy.
- **Client**: `emailVerificationRequired` on `AppConfig` drives `AuthGuard`, which renders `<VerifyEmailNotice />` in place of children. `/auth/verify` is in `AuthGuard`'s `PUBLIC_ROUTES` but deliberately **not** in `AuthProvider`'s, so a session is still resolved there and the page can refresh the user in place instead of demanding a second login. The page scrubs the token from the URL with `history.replaceState` before anything can observe it, and always calls `refreshUser()` after redeeming — `isAuthenticated` inside that mount effect is the pre-`/auth/me` value, so branching on it would skip the refresh every time and leave a stale `emailVerified: false` that re-engages the gate on the next page.

Rollback is setting the flag back to `false`; no schema reversal, and users verified meanwhile stay verified. Deferred: re-verification on email change (no email-change flow exists yet — when one lands it must set `emailVerified = false`), and bounce handling.

### Password reset (signed JWT)

Shares both the `EMAIL_VERIFICATION_ENABLED` flag and its signing key: reset
links and verification links are both signed with `EMAIL_LINK_SIGNING_SECRET`. **The
`purpose` claim is therefore the only thing separating the two token types** —
the signature check cannot tell them apart. Each verifier tests `purpose` for
strict equality before reading any other claim, and
`lib/auth/__tests__/password-reset-token.test.ts` asserts cross-redemption
fails in both directions. Those tests are the barrier, not a formality.

Forging across purposes is not possible without the key, since `purpose` is
inside the signed payload — the risk being defended against is a verifier
defect, not an attacker with a token. Separately, `verifyToken` rejects any
payload carrying a `purpose` claim at all, so neither emailed token can ever be
presented as a session credential.

The token carries `pwh`, a fingerprint of the password hash it was issued
against, which is what makes a stateless token single-use: completing a reset
changes the hash, so every outstanding link dies at once with no token table to
sweep. Confirm also stamps `passwordChangedAt`, and
`resolveUserPrincipalFromToken` rejects any session JWT issued before it — so a
reset evicts an attacker's existing session rather than leaving it live for the
rest of its 7 days.

`POST /api/app/auth/password-reset/request` returns an identical
`{ requested: true }` for every outcome once the feature is enabled — unknown
address, cooldown hit, Resend failure — because it accepts a third-party
address and any outcome-dependent response makes it an account-existence
oracle. The response body is uniform; response *timing* is not, which is a
known and accepted gap. The address lookup is case-sensitive — trimmed but not
lowercased, matching registration and login — because Postgres `@unique` is
case-sensitive and `User@Example.com` is a distinct, loginable row;
lowercasing here would leave such an account permanently unable to reset, and
the uniform response would hide why.

Confirm issues no session. The user signs in afterwards, which proves the reset
worked and keeps an emailed link from being convertible into a session.

### Phone number provisioning (issue #141)

A phone inbox is a real number bought from Twilio, never one a user typed in. The old flow inserted whatever digits it was given; every row that predates this was migrated to `released` (not deleted) by `*_phone_inbox_provisioning`, and the app lists only `pending` and `active`.

- **Reserve → purchase → activate** (`lib/services/phone-provisioning.ts`). A `pending` row is inserted first, and the partial unique index on live numbers (`phone_inboxes_phoneNumber_live_key`, `WHERE status IN ('pending','active')`) makes that insert the arbiter: of two requests racing for one number, one insert wins and the other returns 409 without ever reaching Twilio. Buying first and recording after would let both pay. If the purchase is refused the row goes `failed`; if the *activating write* fails after a successful purchase, the number is released again so a paid number is never orphaned.
- **Eligibility is checked against Twilio's inventory, not by syntax.** `+1` also covers toll-free and Caribbean numbers and `countryCode` is client-supplied, so `provisionPhoneInbox` first asks `isNumberAvailable(country, number)` (the same SMS-capable local inventory the dialog searches, matched with an end-anchored `contains`) and 409s before reserving anything if it is not offered. `isNanpNumber` is only a cheap first filter.
- **A cleanup that cannot confirm the number is gone leaves the row `pending`, never `failed`.** `failed` hides a row, drops its lock and takes it out of `releasePhoneInbox`'s reach; for a possibly-billed number that row is the only record. `pending` keeps it visible and locked, and once stale (5 minutes) its creator can clear it — the clear looks the number up at Twilio by phone number and releases whatever is held.
- **`updatedAt` on a `pending` row is a lease.** A cleaner claims the row with a conditional write that bumps `updatedAt` before contacting Twilio, and activation is conditional on the `updatedAt` it reserved with. Two concurrent clean-ups cannot both proceed (so neither can release a number another organization has since bought), and a slow purchase cannot attach a sid to a row a cleaner has taken.
- **The index is on `status`, not `deletedAt`.** A row soft-deleted but still `active` keeps holding its number, because the number is still ours at Twilio. Release goes through `status: 'released'`. `failed` and `released` rows hold nothing, so a retry or another organization can buy the number. The index is raw SQL; Prisma's differ does not flag it (checked with `migrate diff` against a migrated scratch database).
- **Release on delete is Twilio-first** (`releasePhoneInbox`): a Twilio failure leaves the row `active` and the delete retryable, and a number Twilio no longer has counts as released, so a crash between the two steps heals on retry. There is no grace period and no sweeper — the number returns to the pool and anyone may buy it.
- **Scopes.** Reads are `OrgScope` (organization-wide, `isOwner` in the serializer); buying takes a `PhoneWriteScope` (`toPhoneWriteScope`, user principals only, one membership-checked organization); releasing takes the creator-only `OwnerScope`. The three types are mutually unassignable (`scope.test-d.ts`). Another organization's inbox is a 404, never a 403. A phone inbox has no editable field, so there is no `PATCH`.
- **Plan gates** are checked in order — membership, `phoneInboxesEnabled` (402), `phoneInboxes` count of live numbers (402), then `SMS_ENABLED` (503). `GET /api/app/phoneInbox/available` is gated like a purchase so inventory is not browsable by organizations that cannot buy from it. The paid plan has the feature on with a limit of one (each number is a recurring Twilio charge; larger plans will raise it); Free is off.
- **The webhook URL is set at purchase** from `APP_BASE_URL` (trailing slashes trimmed) by `smsWebhookUrl` in `lib/sms/webhook.ts`, the same function the inbound route verifies against, so the two cannot disagree *at purchase time*. They can still diverge afterwards: Twilio signs the URL stored on the number, the route checks the current `APP_BASE_URL`, so **changing `APP_BASE_URL` makes every existing number fail verification (401, and Twilio does not retry a 4xx) until each number's `smsUrl` is re-pointed at Twilio.** The failure is logged with the URL it checked against (`expectedUrl`). The route it points at is `POST /api/webhooks/sms` (below).
- **Provider failures never echo detail.** `smsFailureResponse` maps `rate-limited`/`unavailable` to 503 and every other `SmsProviderError` to 502 with a fixed message; the redacted original is already logged by `callTwilio`.

### Inbound SMS (issue #142)

`POST /api/webhooks/sms` (`withPublic`) receives Twilio's form-encoded delivery and stores a `PhoneMessage`. Receive-only: the route never replies (empty TwiML `<Response/>`), and `PhoneMessage` has no `direction` or `status` column because nothing is ever sent.

- **The signature is checked over the configured URL, never the request's.** `verifyTwilioSignature` runs the SDK's constant-time `validateRequest` against `smsWebhookUrl(APP_BASE_URL)`. Building the URL from `Host` or `X-Forwarded-Host` would let whoever controls those headers also choose what the signature is checked against; behind a proxy the request URL is whatever the proxy forwards, so a correct signature must still verify there. Bad or missing signature is 401 and nothing is stored.
- **Status codes separate "a retry could help" from "it never will".** Anything a retry cannot fix answers 200 with empty TwiML: an unknown number, a number whose inbox is not `active`, a full quota, a duplicate. Only a store failure a retry might fix (the database) answers 500, after the quota unit is refunded. Whether Twilio actually retries a 5xx on an SMS webhook depends on its configuration (it is documented to retry connection failures and to use a fallback URL, which we do not set) and has **not been verified**; treat a 500 as "a redelivery is possible", not "the message is safe". `SMS_ENABLED=false` is 503; an unparseable request is 400.
- **Ingestion must not fail on message content.** `parseInboundSms` strips NUL bytes (Postgres rejects `\u0000` in `text`, which would turn one odd message into a 500), truncates the body at `MAX_BODY_LENGTH` (4000) without splitting a surrogate pair, and keeps only a media *count*. `From` is stored as presented and is deliberately not required to be E.164: one-time codes mostly arrive from short codes (`32665`) and alphanumeric senders, which are the messages this product exists to read.
- **Only an `active` inbox receives.** The partial unique index from #141 means at most one live row holds a number, so the lookup cannot match two organizations, and a number that changed hands resolves to its current holder while old messages stay on the row they arrived on. A `pending` inbox is skipped, and that is not always a brief window: #141 deliberately leaves a row `pending` when a cleanup cannot confirm the number is gone, so a number that is still held at Twilio may discard every SMS (answered 200) until its creator clears the row.
- **`externalId` is unique on its own, not per inbox.** A `MessageSid` is globally unique, and Twilio signatures carry no timestamp, so a re-sent or replayed delivery stays valid forever. Keyed per inbox, one arriving after the number was released and re-bought would be stored a second time in the new holder's inbox. Keyed on the sid alone it is a `duplicate`.
- **A plan without phone inboxes drops everything.** A lapsed subscription resolves to Free but leaves the number `active` at Twilio, and a plan with no `incomingSmsPerPeriod` key means "unlimited", so `storeIncomingSms` checks `phoneInboxesEnabled` first and counts the message as `sms.dropped`. Releasing numbers when a subscription lapses is not built; until it is, the platform keeps paying Twilio for the number itself.
- **Threading is by counterparty, deterministically.** `threadId` is `${phoneInboxId}:${from}`, so there is no lookup and no race, unlike email, whose thread id is the first message's id.
- **Dedupe and quota copy the email path** (`lib/services/phone-ingest.ts`). The unique `(externalId, phoneInboxId)` key is Twilio's `MessageSid`, which Twilio re-sends on retry. `sms.received` is consumed *before* the insert and refunded on a duplicate or a failed insert; over quota it is dropped and `sms.dropped` (report-only, no limit key) is incremented. The cap is `incomingSmsPerPeriod`; the paid plan has 500 and self-hosted is unlimited by construction. **`sms.received` is hard-capped even on an `overage` plan** (`HARD_CAPPED` in `ee/plans/quota.ts`): Pro is `overage`, which means "keep going and bill the excess", and email overage is reported to Stripe but nothing bills SMS, so honouring `overage` would be uncapped Twilio spend against a fixed fee. A message that Twilio re-sends after the cap is reached is reported as `duplicate`, not `dropped`, when its sid is already stored.
- **`extractedOtp` is filled at ingest by the regex** (and later, when the regex missed, by the guarded LLM fallback) — see *SMS enrichment (issue #146)*.

### Phone inbox UI (issue #143)

`app/phones/[id]/page.tsx` reads real data from `GET /api/app/phoneInbox/[id]/messages`: with no `threadId` it returns one row per counterparty (newest first, with `threadCount` and `unreadCount`), with one it returns that thread's messages **newest first** (the page reverses them for display and pages backwards with "Load older messages"). Oldest-first would open a long thread on its oldest 50 messages and mark the newer, unseen ones read. Same `(createdAt, id)` keyset cursor and `limit` as the email routes. `PATCH` on the same path takes `{ threadId, isRead }`.

- **Read state is a column per message but a thread-level action.** `PhoneMessage.isRead` is inbox-wide, like email's (#138), and `PATCH` flips every live message in one thread. Opening an unread thread marks it read; the badge clears optimistically and is put back if the request fails. Marking takes `MessageReadScope`, so any member of the organization can do it, not only the creator.
- **Soft deletes are filtered by hand.** `PhoneMessage` is not in `SOFT_DELETE_MODELS`, so the soft-delete extension does not apply and the raw thread query writes `"deletedAt" IS NULL` itself, as `grouped-query.ts` does for email. Nothing soft-deletes a phone message yet (releasing a number leaves them in place, and the inbox is no longer browsable once it is `released`), so this is a guard for the day something does.
- **No search and no compose box.** Phone messages have no search vector, and the product is receive-only. The page says so in one line rather than leaving a disabled input.
- **There is no live update.** A Refresh button re-fetches (one in the list pane, one in the conversation pane because the list pane is hidden on small screens while a conversation is open); nothing polls. A new text appears after a refresh or reload. Opening or refreshing a conversation scrolls to its newest message.
- **"Load more" also re-fetches the first page.** Threads are ordered by their latest message, so a text arriving in a thread the user has not reached moves it above the cursor, onto neither page they hold nor the one they asked for. The merge (newer copy wins, sorted by latest message) is what keeps it from disappearing until a manual refresh. A response for a list that has since been replaced is dropped, and Load more is disabled while a refresh is in flight (its cursor belongs to the list being replaced). The open conversation has the same guard: an "older messages" page fetched before a refresh is dropped rather than appended with a gap. A conversation is marked read only once its newest page has loaded (a failed load leaves it unread), and a refresh marks a text that arrived in the open conversation read.
- **One-time codes:** `extractedOtp` renders as a copy button on the message once enrichment (#146) fills it; ingestion never does. A `pending` number shows a notice that it is not receiving, because the webhook answers 200 and discards its texts.
- **Malformed input is a 4xx, not an exception.** A non-UUID inbox id is 404; a cursor whose id is not a UUID or whose instant Postgres cannot store, and a `threadId` that is empty or contains NUL, are 400. `decodeCursor` only checks shape, so the route checks usability.
- **The inbox must be `pending` or `active`** to be read: the lookup is the same `getPhoneInbox` the list uses, so another organization's inbox and a released number are both a 404.

### SMS enrichment (issue #146)

A text gets what an email gets: a one-time code, the same 17 categories and its links.

- **Deterministic part, every plan, at ingest.** `storeIncomingSms` runs `deriveIngestionFields` (before the quota unit is consumed, so a throw cannot leak one) and stores `extractedOtp` and `metadata: { links, timestamps: [] }`. It returns `{ outcome, messageId, needsEnrichment }`; a duplicate whose row has `enrichedAt IS NULL` still reports `needsEnrichment`, so a Twilio re-delivery after a failed enqueue schedules again.
- **LLM part, behind the plan gate.** `enrichPhoneMessage` shares one engine with `enrichMessage` (`lib/llm/enrichment.ts`, a per-table store): same `llmEnrichment` gate, `categories.length > 0` idempotency, shared `llm.enrichments` quota with refund on failure, link sanitising, and the OTP guardrails (asked only when the regex found nothing; accepted only with `Security` and `acceptLlmOtp`; written once while null in one transaction). An empty body (MMS) is a settled skip before any quota is spent. The prompt differs only by wording (`channel: 'sms'`); the email prompt is byte-identical.
- **Scheduling** (`lib/sms/schedule-enrichment.ts`): with `ASYNC_WEBHOOK_PROCESSING_ENABLED` the webhook enqueues `{ phoneMessageId }` on `sms-enrichment-jobs` (`jobId` = the id, finished jobs removed so a re-enqueue is never blocked); without it, enrichment runs in `after()` once Twilio has its answer, best effort and without retry. The worker is started from `lib/instrumentation.ts` when async processing and SMS are both on, and, unlike email's, **throws on an unsettled result** so BullMQ retries. **A failed enqueue never fails the webhook** (the text is already stored; answering 500 would lean on an unverified Twilio retry), and the enqueue is bounded by a 3 s timeout because the queue client waits for a reconnect rather than rejecting when Redis is down. The text sent to the provider has every URL's query, fragment and credentials stripped (an SMS body carries its URLs verbatim, unlike email's `bodyText`).
- **Known gap.** If the provider stays down past the retry window, or an enqueue failed and Twilio never re-delivers, the text keeps `enrichedAt = null`; if the regex also missed, `extractedOtp` stays null. Nothing re-drives it yet (#193).
- **Short-code shapes are pinned, not fixed.** `lib/email/extract-otp.ts` is shared with email and unchanged: "Your Google verification code is 482913." is caught at ingest; "G-482913 is your Google verification code." and a bare "482913" are not, and reach the LLM fallback.
- **Dashboard.** `categories` and `metadata` are on thread rows and thread messages (`enrichedAt` is not published). The phone page shows category badges on rows and an Enrichment side panel (`components/phone-enrichment-panel.tsx`, `lg` and up) for the selected message: the newest by default, or the bubble the user clicked (`aria-pressed`). `lib/enrichment-display.ts` holds the badge colours and `hasMetadataContent`, shared with the email page.

### SMS public API and MCP (issue #148)

Read-only external access to phone numbers and their texts, mirroring email: `GET /api/v1/phoneInbox`, `…/{id}`, `…/{id}/messages`, `…/{id}/messages/{messageId}` and `…/{id}/otp`, plus six `pibx_sms_*` MCP tools. Everything is behind `sms_inboxes:read` (the inbox routes and `list_inboxes`) or `sms_messages:read` (messages, search, thread, OTP).

- **Receive-only means no write tool and no write route.** A number is a recurring Twilio charge, so provisioning and releasing stay dashboard actions behind a user session, and no MCP tool can spend money on a model's say-so. Guard 1's mutation allowlist needed no change: nothing under `/api/v1/phoneInbox` mutates.
- **Same contract as email where a text has the field.** Inbox listing newest first, a `threadId` listing **also newest first (unlike email)**, `grouped`, one `(createdAt, id)` cursor, the same `limit` clamp, the same OTP lookup (`findLatestPhoneOtp`, scanning the last 25, default window 15 minutes, stale distinguished from none, `withinMinutes` parsed by the one shared `parseWindowMinutes` in `lib/search/otp-window.ts`). A text thread is one sender for the life of the number, so oldest-first (email's order) would bury the latest code under months of old ones; `pibx_sms_get_thread` takes a `cursor` to page back.
- **Search is `q`, `from`, `categories` — no `tags`.** A phone message has no search vector, so `q` is a case-insensitive *substring* of the body, not full text. `lib/sms/search-params.ts` wraps the shared parser (same caps, same grouped+search 400) and adds a 400 for `tags` and for NUL bytes, which Postgres rejects in text. **`q` and `from` are LIKE-escaped by hand (`escapeLikePattern`)**: Prisma's `contains` passes `%` and `_` through as wildcards in this setup, so `from=%` would match every message while looking like a filter. The first draft relied on `contains` and a test caught it.
- **Malformed ids and cursors are a 404 or 400, never a Postgres error.** `PhoneInbox` and `PhoneMessage` ids are `@db.Uuid` and the keyset query casts `::uuid`. `lib/sms/input-guards.ts` (`isUuid`, `usableCursor`, `hasNul`) is the one definition, shared by the dashboard route, the v1 routes and the MCP tools; the services return `null` for a non-UUID id.
- **Published fields are an allowlist** (`lib/serializers/public/phone-inbox.ts`, snapshot-tested): inboxes expose `status` (a `pending` number discards its texts) but not `userId`, the provider id or `capabilities`; messages expose `body`, `categories`, `extractedOtp`, `mediaCount` and `isRead` but not `metadata` (link extraction is worker output, which the email contract omits too), `externalId` or `enrichedAt`. `extractedOtp` can appear after the text does: ingest fills it when the regex matches and enrichment (#146) otherwise.
- **`pibx_sms_*` tools are registered only for a key that holds the scope they need** (`smsToolsFor`). Email registers every tool and refuses at call time; doing the same would add six tool descriptions to every existing email-only connection's context. A call to a tool the key was not shown is answered by the SDK as an unknown tool (never data); the per-tool `authorize` is a second check unreachable through the route today. `lib/mcp/tools.ts` exports the shared helpers and `registerTools`.
- **Scopes are not defaults.** `DEFAULT_API_KEY_SCOPES` stays email-only: a new key must not silently read texts, which carry sign-in codes.
- **The OpenAPI document is now two modules merged** (`lib/openapi/email-inboxes.ts` + `phone-inboxes.ts` → `spec.ts`), which `app/api/docs`, `scripts/export-openapi-spec.ts` and guard 6 all read. `info.title` is unchanged because SDK and docs naming derive from it. **The generated SDKs under `sdk/` have not been regenerated** (it needs a JDK, and publishing is deferred), so they do not have the phone methods until `npm run sdk:generate` runs; the phone operations carry no `x-codeSamples` for the same reason.

### Inbox creation policy (issue #98)

Address *syntax* validation (`lib/email-address.ts`) never claimed to know which domains we can receive at, so creation used to accept any well-formed address. Two rules now sit on every write path, both in `lib/validation/inbox-policy.ts`:

- **Domain allowlist** — `EMAIL_INBOX_ALLOWED_DOMAINS` (above). Unconfigured → 503; wrong domain → 400.
- **Impersonation blocklist** — `lib/security/blocked-inbox-terms.ts`, applied to the local part *and* the display name → 422. Because every inbox now sits on a domain we own and genuinely receive at, `amazon-security@<our-domain>` is not a spoof but a working address for collecting phishing replies; `pi-support@` is the same aimed at our own users. Matching normalizes (lowercase → leetspeak fold → strip non-alphanumerics) so `g-o-o-g-l-e`, `g00gle` and `g.o.o.g.l.e` all collapse to `google`. Distinctive brands match as substrings; short or English-colliding terms (`pi`, `x`, `ups`, `chase`, `meta`, `wise`) match only as standalone tokens, so `pizza` and `purchase` survive. Display names are additionally ASCII-only — a Cyrillic `Аmazon` normalizes to `mazon` and only the charset guard stops it.
- **Length caps** — `MAX_LOCAL_PART_LENGTH` (50) and `MAX_NAME_LENGTH` (100) in `lib/validation/inbox-policy-messages.ts`, both → 400. Deliberately tighter than the RFC 254-character *address* cap in `lib/email-address.ts`, which answers "can SMTP route this" rather than "would we provision this". The local-part cap also limits the padding available for burying a lookalike past the substring blocklist. The local part is measured after normalization, the display name after trimming; a blank name is still an absent optional field, not a violation. Existing rows predating the caps are untouched — the address is immutable on `PATCH`, but a name over 100 characters must be shortened before that inbox can be renamed at all.

**Both routes must call the policy, and rename is not optional.** `PATCH /api/app/emailInbox/[id]` runs the same name check as `POST`; without it an inbox is created as `qa` and renamed to `Amazon Support` afterwards, and the blocklist is worthless. The rules live in `lib/` rather than a route handler precisely so a future creation path cannot quietly skip them.

**A malformed `email` on `PATCH` is a 400, not the 409.** `updateInboxForWrite` judges syntax before it compares against the stored address, because `parseInboxAddress` answers `null` both for "malformed" and for "a different address" — folding the two together reported `not-an-address` as *"the address of an inbox cannot be changed"*, which disagreed with `POST`'s 400 for the identical string and told a caller who mistyped an address they were not changing that the field is frozen. The ordering is safe rather than an oracle: the owner-scoped row is resolved first, so neither status is reachable without mutation authority.

The client half (`components/create-email-dialog.tsx`) composes the address from a local-part input plus a fixed suffix (one domain) or a `Select` (two or more) — the user cannot type a domain at all — and shows inline field errors. It is convenience; the server rejects the same inputs when a request bypasses the UI. Shared wording lives in `lib/validation/inbox-policy-messages.ts`, which imports nothing so the client can use it without pulling Pino into the browser bundle.

The allowlist reaches the browser as `config.emailInboxDomains` on `GET /api/app/auth/me` — see the `AppConfig` note under Response envelope below — never as a `NEXT_PUBLIC_*` var, which would be inlined at build time and need a rebuild to change.

### Client-visible config (`AppConfig`)

`GET /api/app/auth/me` returns the user fields plus a sibling `config` object built by `getAppConfig()` (`lib/config/app-config.ts`). `AuthProvider` already fetches that route once on mount, so config costs no extra round-trip; read it through `useAuth().config`, never off `user.config`. `login`/`register` deliberately do **not** carry it — they nest the user under `{ user: ... }` and are followed by a `/me` refetch anyway, hence `User.config` is optional.

**`AppConfig` is an allowlist type and the review gate.** Everything in it is published to every authenticated user, so nothing secret goes in it; `lib/config/__tests__/app-config.test.ts` pins the exact key set so an addition cannot land unnoticed. `useAuth()` falls back to empty values when the server sends none — empty must always read as "feature unavailable", never "no restrictions".

### Email ingestion (Resend webhook)

`app/api/webhooks/email/route.ts` receives `email.received` events from Resend.
- **HMAC validation**: `x-webhook-signature` + `x-webhook-timestamp` headers, verified against `RESEND_WEBHOOK_SECRET`, with a 5-minute replay window (`validateSignature`). Uses `crypto.timingSafeEqual`.
- **Threading**: `determineThreading` first matches by `In-Reply-To` / `References` headers against `EmailMessage.messageId`, then falls back to subject match (stripped `Re:`/`Fwd:` prefix) within the same inbox. New threads use the new message's own DB id as `threadId`.
- Resend's outgoing `Message-ID` doesn't always match what the recipient sees, hence the subject fallback — don't remove it.
- Duplicates are silently skipped via Prisma error code `P2002` on the `(externalId, inboxEmailAddressId)` unique constraint.

### Message search (issue #106)

Four query parameters on **both** `GET /api/app/emailInbox/[id]/messages` and `GET /api/v1/emailInbox/{id}/messages`: `q` (full-text over subject and body), `from` (case-insensitive substring), `tags` and `categories` (exact, OR within a parameter, AND across them). Both routes call the same parser, `lib/search/message-search-params.ts`, so the published contract and the dashboard cannot drift apart on what a parameter means.

**Search filters; it does not rank.** Results stay `createdAt DESC, id DESC` and the existing `(createdAt, id)` keyset cursor keeps working verbatim, so a client can add `?q=` to a request without a second pagination contract. `ts_rank` ordering would need a float in the cursor and is deliberately deferred.

**`grouped=true` + any search parameter is a 400.** Grouped mode collapses to one row per thread via `DISTINCT ON`, and every available answer for "what does it mean for a *thread* to match" either changes what `threadCount` counts or returns a row that does not contain the search term. The dashboard list defaults to grouped, so a search UI must send `grouped=false`.

**`EmailMessage.bodyText`** holds the searchable plain text: the sender's `text` part when there is one, otherwise text extracted from `html` by `lib/email/extract-body-text.ts` (the `html-to-text` package). It is derived at write time on both paths that create messages — the webhook ingest and the send route — and deliberately *not* during enrichment, which is LLM-gated and optional; "searchable only once enriched" would be an invisible gap. Extraction uses a real parser rather than a tag-stripping regex because templated marketing mail carries multi-kilobyte `<style>` blocks, and indexing those fills the vector with CSS selectors.

**`EmailMessage.searchVector` is a STORED generated column**, not a trigger and not an application write, so the index cannot drift from the row. Three things about it are load-bearing:

- **`to_tsvector` is called with an explicit `'english'::regconfig`.** The one-argument form resolves `default_text_search_config` at call time and is therefore STABLE, not IMMUTABLE; Postgres rejects it in a generated column with *"generation expression is not immutable"*.
- **The `left(...)` caps are a correctness bound.** `to_tsvector` raises once the vector exceeds 1 MB and a generated column is computed during `INSERT`, so without them an oversized email would not merely be unsearchable — it would **fail ingestion**. Verified: 300k distinct words needs 3.4 MB and aborts; capped at 100k characters it is ~220 KB. The cap is duplicated in `MAX_BODY_TEXT_LENGTH`, but the SQL one is what makes the failure unreachable.
- **The `@default(dbgenerated(...))` on the field is not a default** — the column has none. It is the only way to tell Prisma's differ the value comes from an expression, and it must match `information_schema` byte for byte. Without it `prisma migrate diff` reports permanent drift and the next `prisma migrate dev` offers to "fix" it by dropping the generation expression, silently turning the search index into a column nothing writes.

**Existing rows were not backfilled.** The `ALTER TABLE` rewrite computes the vector for every row, so subject search covers all mail immediately and body search covers everything that arrived with a text part — the expression is `coalesce("bodyText", text, '')`. Only the bodies of pre-existing HTML-only mail are missing. A batched re-derive is the escape hatch if that gap matters; writing `bodyText` updates the generated column automatically.

**Querying is raw SQL** (`lib/services/message-search.ts`), because Prisma's `search` operator needs a preview flag, emits `to_tsquery` — which *raises* on input like a stray `&`, turning a search box into a 500 — and cannot reference an `Unsupported` column at all. `websearch_to_tsquery` is total and gives callers `"quoted phrases"`, `or` and `-negation` for free. Consequences that must not be "simplified" away:

- **`deletedAt IS NULL` is written by hand.** Raw SQL bypasses the soft-delete extension in `lib/db.ts`; without it search is a read path that serves deleted mail.
- **`from` is LIKE-escaped** (`\`, `%`, `_`). Unescaped, `from=%` is a filter that silently matches everything.
- **`MESSAGE_COLUMNS` (`lib/services/message-columns.ts`) exists to keep `searchVector` out of the projection.** A tsvector over a 100k-character body is ~220 KB, so a `SELECT *` on a 50-row page would drag ~11 MB out of Postgres for a column no serializer reads. `grouped-query.ts` was switched off `SELECT *` for the same reason — Postgres has no `SELECT * EXCEPT`. Add new columns to that list.

Stop words follow from the `english` configuration: a query of only common words (`the is`) matches nothing rather than everything. Non-English mail degrades to roughly `simple` behaviour; per-message language detection is out of scope.

`bodyText` and `categories` are now in **both** serializers. `categories` was previously withheld from the public contract as worker-internal state; shipping a `categories` filter while hiding the field would mean callers filter on something they cannot read back.

A third caller now uses the same parser: `pibx_email_search_messages` on the MCP surface (below). It renders its typed arguments back into a `URLSearchParams` and hands them to `parseMessageSearch` rather than building a `MessageSearch` itself — the one-parser guarantee is only worth as much as the number of callers that actually go through it.

### MCP server (issue #104)

`POST /api/mcp` exposes the read-only email surface over MCP, authenticated with an existing `sk_live_` API key. Off unless `MCP_ENABLED=true`, in which case the route 404s — a feature that is off should not advertise that it exists.

**Tool handlers call the service layer in process.** `toOrgScope(principal)` → `listMessages(scope, …)`, exactly as the `/api/v1` routes do. Building MCP as a shim that forwards the caller's key to our own `/api/v1` would be the token-passthrough pattern the MCP security spec forbids outright ("MCP servers MUST NOT pass through the token received from the MCP client"); "both ends are ours" is not an exemption, and in-process avoids it by construction.

**Nothing here can mutate, and that is a type-level fact rather than a policy.** A mutating service takes an `OwnerScope`, `toOwnerScope` accepts only a `UserPrincipal`, and the only principal reaching this tree is an `ApiKeyPrincipal` — so the compiler refuses a write regardless of what a prompt-injected model asks for. That property is the entire reason it is defensible to let a model choose the calls.

Six tools, all prefixed `pibx_email_`: `list_inboxes`, `list_messages`, `search_messages`, `get_message`, `get_thread`, `get_latest_otp`. Two segments in the prefix doing two jobs — `pibx_` because tool names are only server-scoped and users connect many servers, `email_` because a `PhoneInbox` already exists in the schema and MCP has no alias mechanism, so a rename after the first client config exists is a hard break. That prefix has since paid off: the phone tools are `pibx_sms_*` (see *SMS public API and MCP*), with no rename and no collision.

- **`search_messages` is a separate tool from `list_messages`, and has no `grouped` argument.** `parseMessageSearch` rejects grouped+search with a 400; a single tool carrying both would advertise a combination guaranteed to fail, and a model will try it. Omitting the field makes the invalid state unrepresentable in the schema instead of caught at runtime.
- **Schemas are plain JSON Schema through `fromJsonSchema`, not Zod.** This repo is on `zod@3` and `@modelcontextprotocol/server` installs `zod@4` nested; schemas from one instance are not reliably readable by the other. The SDK only needs a JSON Schema to advertise and a validator, and `fromJsonSchema` supplies both — so the version question never arises. Argument validation still happens (a missing required field comes back as `isError`, not a crash).
- **MCP exposes create and update but never delete** — the one deliberate asymmetry with `/api/v1`, which does expose `DELETE` on `email_inboxes:delete`. A REST client deletes because someone wrote code to; a tool call can be chosen by a model reading an attacker-controlled message body. Mechanically: there is no `toInboxDeleteScope` call anywhere in `lib/mcp/`, so the compiler will not let a tool reach `deleteInbox`.
- **Every read tool is annotated `readOnlyHint: true`; the two write tools are not.** The spec defaults are `destructiveHint: true` and `openWorldHint: true`, so omitting annotations advertises a tool as destructive, and clients gate confirmation prompts on it. `create_inbox` is `idempotentHint: false` and `update_inbox` is `true` — a client retrying on timeout uses that to decide whether a second attempt is safe, and calling create twice claims two addresses.
- **`isError: true` vs a JSON-RPC error is a real distinction.** Anything the caller could fix by calling differently — missing scope, invisible inbox, bad cursor, a search parameter over its cap — is a tool result with a corrective sentence. JSON-RPC errors are reserved for unknown-tool and malformed-request.
- **`lib/serializers/mcp/` defaults to snippets and never emits `html` at any verbosity.** Claude Code caps a tool result at 25,000 tokens; one templated marketing email can clear the warning threshold alone. Full bodies come from `get_message` or `response_format: detailed`, and even those are capped with a marker saying how much was dropped — without it a model reads a truncated body as a complete one.
- **The server object is built per request**, closing over that request's principal. The transport is stateless, so there is nothing to reuse, and a module-level server would need the principal in a mutable global that concurrent requests would race on.

`withApiKey({ scopes: [] })` looks like it checks nothing; the empty array satisfies the route-level AND-check while still resolving the key, enforcing revocation and expiry, and attaching the `'apiKey'` tag the guards read. Scopes are then checked per tool, because one route-level declaration cannot express "this call needs `email_inboxes:read` and that one needs `email_messages:read`" when both arrive down the same POST.

`MCP_ALLOWED_ORIGINS` is the DNS-rebinding defense the transport spec requires: **absent `Origin` is allowed, present-and-unknown is refused**, and the list is empty by default. Every supported client (Claude Code, Cursor, VS Code, claude.ai) is a server-side or native caller that sends no `Origin`, so the default costs nothing real. The expected origin is operator configuration and never derived from the request — comparing against `Host`/`X-Forwarded-Host` would let the attacker supply both sides of the comparison, the same call already made for `APP_BASE_URL`.

Entries are **validated and canonicalised at boot**, not at request time: each must parse to a comparable `URL.origin`, and anything that does not — a bare host, `localhost:4000` (which `new URL` accepts with an *empty* host), or a non-special scheme like `chrome-extension://` whose origin serialises as the string `"null"` — fails `assertConfig()` naming the variable. Dropping them silently, which is what the first cut did, is the worst option available: `MCP_ALLOWED_ORIGINS=app.example.com` parses, contributes nothing, and 403s every request it was written to admit with no error to grep for. `normalizeOrigin` in `lib/config/primitives.ts` is the single definition of "is this an origin", used by both the schema and `checkOrigin`, so config cannot accept a value the comparison then ignores.

Rate limiting reuses `lib/security/rate-limit.ts` under a new `mcp` scope rather than adding a third limiter, keyed on `apiKeyId` — a credential we issued is a stabler bucket than an address behind a shared NAT, and it is present on every request here, unlike a trustworthy IP.

The route returns the JSON-RPC envelope **verbatim**, a deliberate exception to the `jsonSuccess` rule: wrapping it would make the response unparseable to every MCP client, and `lib/api-client.ts` (which auto-unwraps `data.data`) never calls this route. MCP paths must also stay out of `lib/openapi/email-inboxes.ts` — guard 6 requires every documented path to start with `/api/v1`.

**Not in `AppConfig`.** Nothing in the dashboard branches on whether MCP is on, and `AppConfig` is an allowlist published to every authenticated user; adding a key there is a review gate, not a default.

### Observability: log search & tracing (EE)

EE/SaaS-only — build-time gated the same way as billing: the wiring lives in
`ee/observability/`, stripped from Community builds by `scripts/foss.mjs`
(covered by the existing `ee` entry in `COMMERCIAL_PATHS`, since it's nested
under `ee/` — no separate entry was needed). A second, independent runtime
flag, `OBSERVABILITY_ENABLED` (default `false`), means it's off even on an EE
build until an operator turns it on — not tied to `COMMERCIAL_ENABLED`, since a
self-hosted EE deployment without Stripe billing should still be able to
enable it.

Ships logs and traces directly from the running container over OTLP — no
bundled Grafana/Loki/Tempo, no sidecar container. `docs/architecture/observability.md`
covers the design; `docs/observability-operator-guide.md` covers self-hosted
setup (Grafana Cloud's free tier is the reference backend, but the code is
vendor-neutral — any OTLP-compatible endpoint works, since
`OTEL_EXPORTER_OTLP_ENDPOINT`/`OTEL_EXPORTER_OTLP_HEADERS` are standard
OpenTelemetry SDK env vars, not Grafana-specific ones).

Two independent pieces, split shared-vs-EE the same way commercial enforcement
is: trace-log correlation (`lib/logger.config.ts`'s Pino `mixin`, using only
`@opentelemetry/api`) is unconditional and inert without a registered SDK, so
it's safe in Community code. Actually registering the SDK
(`ee/observability/init.ts`'s `initializeObservability()`, called from the
root `instrumentation.ts`) is EE-only. `registerExtraLogTransport()` in
`lib/logger.config.ts` must be called before the first `getLogger()`/`logger.*`
call in the process — Pino has no API to add a transport after construction —
which is why `initializeObservability()` runs immediately after
`assertConfig()`, before `initializeCommercialPlans()` (the first thing that
would otherwise create the logger singleton).

Two manual spans exist, for different reasons. `webhook.process_email_job`
(`processEmailWebhookJob` in `lib/webhooks/worker.ts`) covers the one
execution path with genuinely no automatic tracing — a BullMQ job is not an
HTTP request, so `@vercel/otel`'s auto-instrumentation never sees it.
`llm.enrich_message` (`lib/llm/enrichment.ts`) is a nested child span on both
the synchronous webhook route, which *is* auto-traced by `@vercel/otel` (it's
a child span there purely for visibility into that specific step), and the
async worker path, which reaches it through `webhook.process_email_job`.

### Prisma 7 (non-default setup)

- Generator is `prisma-client` (NOT `prisma-client-js`), output to `lib/generated/prisma` (gitignored).
- Import from `@/lib/generated/prisma/client`, **not** `@prisma/client`. Enums (e.g. `WebhookStatus`) also import from there.
- Datasource URL lives in `prisma.config.ts` (`process.env.DATABASE_URL`), not in `schema.prisma`.
- `PrismaClient` **requires** the `@prisma/adapter-pg` adapter: `new PrismaClient({ adapter: new PrismaPg({ connectionString }) })`. The shared instance is in `lib/db.ts` with the standard global-singleton pattern for hot reload.

### Next.js 16 specifics

- Dynamic route params are async: `{ params }: { params: Promise<{ id: string }> }`, must `await params`. See `app/api/v1/apiKeys/[id]/route.ts:6`.
- Dev/start ports default to 4000 in `package.json`.

### Testing (Vitest + MSW + jsdom)

- `test/setup.ts` starts MSW with `onUnhandledRequest: 'error'` — every fetch in a test must have a handler in `test/mocks/handlers.ts` or be overridden per-test.
- `next/navigation`, `next/link`, and `next-themes` are mocked globally in setup. `localStorage` is cleared between tests; `window.confirm` returns true; `navigator.clipboard` is stubbed.
- `vitest.config.ts` sets `NEXT_PUBLIC_API_MODE=local` and aliases `@` to repo root (matches `tsconfig.json` paths).
- **`AUTH_RATE_LIMIT_ENABLED=false` in the test baseline**, unlike production. Suites that exercise the limiter turn it on with `withConfigEnv` *and* inject a `FakeRedis`; the default only ever affected suites doing neither, which reached the `REDIS_URL` fixture and talked to whatever Redis the developer had running. Counters then survive between runs, so `npm test` a few times within the hour trips the 5-per-hour register limit and fails tests that have nothing to do with rate limiting — while CI, with nothing on 6379, stays green.
- Component tests live in `components/__tests__/` and `app/api-keys/__tests__/`.

### Integration tests (real Postgres)

`npm run test:integration` runs `test/integration/**` against a real database — no
mocks for db/auth. Requires `.env.test` with `TEST_DATABASE_URL` pointing at a
dedicated DB whose name contains "test" (a safety guard refuses anything else).
The DB is created, migrated, and dropped per run (`KEEP_TEST_DB=1` to keep it).
These are excluded from `npm test`.

**`TEST_DATABASE_URL` is the only variable an operator sets.** `vitest.integration.config.ts`
loads `.env.test` itself, so nothing has to be exported by hand — previously nothing
loaded it at all and the suite died on an unset `TEST_DATABASE_URL` with the file
sitting right there. It loads `.env.test` and deliberately **not** `.env`: Vite's
`loadEnv()` would pull in the development `DATABASE_URL`, and this suite `TRUNCATE`s
every table it can reach. `override: false`, so a genuinely exported variable still
wins and CI can inject the URL directly.

Every other variable the app needs in order to boot — `AUTH_JWT_SECRET`, `RESEND_WEBHOOK_SECRET`,
`HEALTHZ_DETAIL_SECRET`, `AUTOMATION_SWEEPER_SECRET`, `AUTH_*`, `EMAIL_INBOX_ALLOWED_DOMAINS` — is
assigned by `test/integration/setup/setup.ts`, unconditionally, and cannot be
configured from `.env.test`. They are fixtures rather than deployment config: no test
asserts anything about their values, so a run whose outcome depends on what an operator
typed is not reproducible. This is not hypothetical — a local `.env.test` carrying
`AUTH_JWT_SECRET=test-jwt-secret` sat one character under the 16-char floor `lib/config`
enforces, and failed all 233 tests with a `ConfigError` raised at the first `signToken`,
nowhere near the file at fault. Assignment is unconditional rather than
default-if-unset for that exact reason: deferring to a value an operator already got
wrong would leave the trap armed.

## Known issues & vulnerabilities

**TypeScript errors (pre-existing)**:
- `app/phones/[id]/page.tsx` and `app/phones/page.tsx` have TS errors around `MobileSidebarProps`
- `test/integration/setup/setup.ts` uses top-level await, which trips TS1378 under the repo's `tsconfig` target (harmless — Vitest/esbuild transpiles it; `next build` has `ignoreBuildErrors`)

**Security vulnerabilities** (pre-existing, require major version upgrades):
- **Next.js 16.0.3**: Multiple critical RCE, DoS, and XSS vulnerabilities. Requires upgrade to 16.2.7+ (breaking changes). See `npm audit` for details.
- **PostCSS**: XSS via unescaped `</style>` tags (bundled with Next.js)
- **@hono/node-server**: Middleware bypass via repeated slashes (used transitively via Prisma)
- Peer dependency warnings from `swagger-ui-react` are non-critical (works with React 19 despite only declaring support for 15-18)
