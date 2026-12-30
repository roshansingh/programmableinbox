---
sidebar_position: 3
title: Tool Reference
---

# Tool Reference

The eight email tools are prefixed `pibx_email_`. Every tool call is scoped to
the organization your API key belongs to, exactly like the REST API.

| Tool | Does | Needs |
|---|---|---|
| `pibx_email_list_inboxes` | List inboxes in your organization | `email_inboxes:read` |
| `pibx_email_list_messages` | List messages in an inbox, optionally grouped into threads | `email_messages:read` |
| `pibx_email_search_messages` | Search messages by text, sender, tags, or categories | `email_messages:read` |
| `pibx_email_get_message` | Fetch one message in full | `email_messages:read` |
| `pibx_email_get_thread` | Fetch every message in a thread | `email_messages:read` |
| `pibx_email_get_latest_otp` | Fetch the most recent one-time code delivered to an inbox | `email_messages:read` |
| `pibx_email_create_inbox` | Creates a new email inbox and returns it. The address must be on a domain this account can receive at, and cannot be changed afterwards — create another inbox instead. | `email_inboxes:create` |
| `pibx_email_update_inbox` | Rename an existing email inbox | `email_inboxes:update` |

`pibx_email_search_messages` has no `grouped` argument — grouping and
searching together isn't supported (see [Search](../using-programmableinbox/search)),
so the combination isn't offered as an option in the first place.

## SMS tools

Six more tools, prefixed `pibx_sms_`, read the texts received by your phone
numbers. They are read-only: you can't buy, release or send from a number
through MCP.

| Tool | Does | Needs |
|---|---|---|
| `pibx_sms_list_inboxes` | List your phone numbers | `sms_inboxes:read` |
| `pibx_sms_list_messages` | List texts on a number, optionally grouped into threads | `sms_messages:read` |
| `pibx_sms_search_messages` | Search texts by body, sender, or category | `sms_messages:read` |
| `pibx_sms_get_message` | Fetch one text in full | `sms_messages:read` |
| `pibx_sms_get_thread` | Fetch the texts from one sender, newest first, paging back with a cursor | `sms_messages:read` |
| `pibx_sms_get_latest_otp` | Fetch the most recent one-time code texted to a number | `sms_messages:read` |

These tools only appear in your client when the key holds the scope they need.
A key without `sms_*` scopes sees only the email tools above, and a key with
`sms_messages:read` but not `sms_inboxes:read` sees the five message tools but
not `pibx_sms_list_inboxes`.

Differences from the email tools: `q` is a case-insensitive substring of the
text, not a full-text query, and there are no tags. `pibx_sms_search_messages`
likewise has no `grouped` argument.

## Response size

By default, message bodies come back as short snippets rather than full
HTML, since a single templated marketing email can otherwise consume an
entire tool-call response budget on its own. Pass
`response_format: "detailed"` to `pibx_email_get_message` for the full body
when you actually need it — even then, an oversized body is capped with a
marker noting how much was cut, so a truncated body is never presented as if
it were complete.
