# SMS v1 public API + MCP parity (issue #148) Implementation Plan

**Goal:** Read-only external access to phone inboxes and their texts: `GET /api/v1/phoneInbox/**` (incl. `/otp`) and six `pibx_sms_*` MCP tools, behind new `sms_inboxes:read` / `sms_messages:read` scopes.

**Architecture:** Mirror the email surface. New `OrgScope` read functions in `lib/services/phone-message.ts`, hand-written public and MCP serializers, a second OpenAPI module merged into one served spec, and an SMS tool list registered beside the email one through a shared registration helper. No write path of any kind (receive-only epic), so there is nothing to gate beyond scope.

**Spec:** issue #148 and its planning comment; `docs/superpowers/specs/2026-11-04-sms-inbound-inbox-design.md`; CLAUDE.md "Inbound SMS", "SMS enrichment", "MCP server".

## Decisions (mine, to be confirmed in the PR)

1. **`search_messages` filters are `q`, `from`, `categories` — no `tags`.** Phone messages have no tags and no search vector. `q` is a case-insensitive *substring* of the body (Prisma `contains`, which escapes `%`/`_`), not full text. REST `tags` is a 400, the MCP tool has no `tags` argument. The same `parseMessageSearch` parser supplies caps and the grouped+search 400, so the two channels cannot drift on those.
2. **Thread order matches email: a `threadId` listing is oldest-first**, the inbox-wide listing newest-first, one cursor contract. (The dashboard's own route is newest-first for its paging UI; the external surface follows email so a client written for one works for the other.)
3. **`metadata` is not published**, matching email, where link metadata is worker output outside the public contract. `categories` and `extractedOtp` are.
4. **Public inbox shape omits `capabilities`, `userId` and the provider id**; keeps `status` (`pending` | `active`), because a `pending` number discards texts and a client must be able to tell.
5. **Scopes are not added to `DEFAULT_API_KEY_SCOPES`.** A new key stays email-only until someone ticks the SMS boxes.
6. **Guard 1 needs no change**: every route here is GET. Guard 6 and the docs route move to the merged spec so the phone paths are checked.
8. **`pibx_sms_*` tools are registered only for a key that holds the scope the tool needs.** Email registers all its tools for every key and refuses at call time; doing that here would add six tool descriptions to the context of every existing email-only connection. A key with `sms_messages:read` alone sees the five message tools and not `list_inboxes`. Calls to a tool the key cannot reach are still refused with the same corrective text, in case a client cached a list.
7. **Generated SDKs are not regenerated** (needs a JDK, publishing is deferred); the phone paths reach `sdk/openapi.json` on the next `npm run sdk:export-spec`. Hand-written `x-codeSamples` are omitted for the same reason.

## Global Constraints

- Every handler is `withApiKey`; org-wide `OrgScope` via `toOrgScope`; another organization's inbox is a 404 identical to a missing one.
- Soft-deleted messages and non-live inboxes (`released`/`failed`) are never returned. `PhoneMessage` is not in `SOFT_DELETE_MODELS`: write `deletedAt: null` by hand.
- A non-UUID inbox, message id or cursor id is a 404 / 400, never a Postgres error.
- MCP tools are `readOnlyHint: true`, named `pibx_sms_*`, call services in process, never emit anything but text (no media is stored).

## Tasks

1. **Scopes** — `lib/api-key-scopes.ts` (+ descriptions, test, dashboard/fixture tests).
2. **Input guards + services** — `lib/sms/input-guards.ts` (`isUuid`, `usableCursor`, `hasNul`; app route reuses them); `listPhoneMessages`, `getPhoneMessage`, `findLatestPhoneOtp` in `lib/services/phone-message.ts`; integration tests on real Postgres.
3. **Public serializers** — `lib/serializers/public/phone-inbox.ts`, snapshot-tested.
4. **v1 routes** — inbox list/get, messages list, message get, otp; unit tests per route.
5. **OpenAPI** — `lib/openapi/phone-inboxes.ts`, merged by `lib/openapi/spec.ts`; docs route, export script, guard 6 switch to it.
6. **MCP** — `lib/serializers/mcp/phone-inbox.ts`, `lib/mcp/sms-tools.ts`, shared registration, route wiring.
7. **Docs + verification + review + PR.**

## Review Focus

- A cursor or id that is not a UUID (400/404, not 500).
- A `from`/`q` containing `%` or `_` matches literally.
- Another organization's inbox, and a `released` inbox, are 404 on every route and tool.
- A key with only `email_*` scopes gets 403 on every SMS route and a corrective tool error.
- A soft-deleted message never appears in a list, a get or an OTP lookup.
- A stale OTP (older than the window) is told apart from no OTP.
