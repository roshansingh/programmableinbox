/**
 * OpenAPI for the read-only phone (SMS) inbox routes (#148), merged with the email
 * spec by `./spec.ts`. Hand-written like `email-inboxes.ts`, and held to the
 * serializers by `__tests__/spec.test.ts`: the schemas below list exactly the
 * fields in `lib/serializers/public/phone-inbox.ts`.
 *
 * No `x-codeSamples` here: those are per-language snippets keyed to the generated
 * SDK method names, and the SDKs have not been regenerated for these paths.
 */

export const PHONE_TAG = {
  name: 'Phone Inboxes',
  description:
    'Read-only access to phone numbers (SMS inboxes) and the texts they received. '
    + 'Receive-only: numbers are bought and released from the dashboard, and nothing can be sent.',
} as const

const TAGS = ['Phone Inboxes']
const SECURITY = [{ ApiKeyAuth: [] as string[] }]

function errorResponse(description: string) {
  return {
    description,
    content: {
      'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } },
    },
  }
}

const UNAUTHORIZED = errorResponse('Unauthorized - missing or invalid API key')

const idParam = {
  name: 'id',
  in: 'path',
  description: 'The phone inbox ID',
  required: true,
  schema: { type: 'string', format: 'uuid' },
} as const

const NOT_FOUND_NOTE =
  'An inbox that belongs to another organization, or that has been released, is reported as not found, '
  + 'the same as one that does not exist.'

export const phonePaths = {
  '/api/v1/phoneInbox': {
    get: {
      summary: 'List phone inboxes',
      description:
        'Returns the phone numbers held by the organization, newest first. Released numbers are not listed. '
        + 'Requires API key with `sms_inboxes:read` scope.',
      operationId: 'listPhoneInboxes',
      tags: TAGS,
      security: SECURITY,
      responses: {
        '200': {
          description: 'Successfully retrieved phone inboxes',
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  data: { type: 'array', items: { $ref: '#/components/schemas/PhoneInbox' } },
                },
                required: ['data'],
              },
            },
          },
        },
        '401': UNAUTHORIZED,
        '403': errorResponse('Forbidden - API key lacks required scope (sms_inboxes:read)'),
      },
    },
  },
  '/api/v1/phoneInbox/{id}': {
    get: {
      summary: 'Get a phone inbox',
      description: `Returns one phone inbox. ${NOT_FOUND_NOTE} Requires API key with \`sms_inboxes:read\` scope.`,
      operationId: 'getPhoneInbox',
      tags: TAGS,
      security: SECURITY,
      parameters: [idParam],
      responses: {
        '200': {
          description: 'Successfully retrieved the phone inbox',
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: { data: { $ref: '#/components/schemas/PhoneInbox' } },
                required: ['data'],
              },
            },
          },
        },
        '401': UNAUTHORIZED,
        '403': errorResponse('Forbidden - API key lacks required scope (sms_inboxes:read)'),
        '404': errorResponse('Phone inbox not found'),
      },
    },
  },
  '/api/v1/phoneInbox/{id}/messages': {
    get: {
      summary: 'Get messages from a phone inbox',
      description:
        'Returns the texts a phone inbox received, newest first, with cursor pagination and optional '
        + 'filtering. With `threadId` only that thread is returned, still newest first (unlike email): a '
        + 'thread is one sender for the life of the number, so the latest texts must come first. '
        + 'Requires API key with `sms_messages:read` scope.',
      operationId: 'getPhoneInboxMessages',
      tags: TAGS,
      security: SECURITY,
      parameters: [
        idParam,
        {
          name: 'limit',
          in: 'query',
          description: 'Number of messages per page (default: 50, max: 100)',
          required: false,
          schema: { type: 'integer', minimum: 1, maximum: 100 },
        },
        {
          name: 'cursor',
          in: 'query',
          description: 'The `nextCursor` of the previous page. Omit for the first page.',
          required: false,
          schema: { type: 'string' },
        },
        {
          name: 'threadId',
          in: 'query',
          description: 'Restrict to one thread. Take the id from the `threadId` of any message in it.',
          required: false,
          schema: { type: 'string' },
        },
        {
          name: 'grouped',
          in: 'query',
          description:
            'If true, returns only the latest text per thread, with `threadCount`. '
            + 'Cannot be combined with any search parameter — the combination returns 400. Ignored when `threadId` is set, in which case search is allowed.',
          required: false,
          schema: { type: 'boolean' },
        },
        {
          name: 'q',
          in: 'query',
          description:
            'Case-insensitive substring of the message body, matched literally (`%` and `_` are '
            + 'ordinary characters). This is a substring match, not full-text search. Results stay in '
            + 'reverse-chronological order — this filters, it does not rank.',
          required: false,
          schema: { type: 'string', maxLength: 200 },
        },
        {
          name: 'from',
          in: 'query',
          description: 'Case-insensitive substring of the sender, e.g. a short code (`32665`) or a name (`GOOGLE`).',
          required: false,
          schema: { type: 'string', maxLength: 200 },
        },
        {
          name: 'categories',
          in: 'query',
          description:
            'Return texts carrying any of these categories (exact match, OR-combined). Repeat the '
            + 'parameter: categories=a&categories=b. A comma-separated single value is also accepted. Max 20 values. '
            + 'Categories are assigned by enrichment, so a text has none until it has been enriched.',
          required: false,
          schema: { type: 'array', items: { type: 'string' }, maxItems: 20 },
          style: 'form',
          explode: true,
        },
      ],
      responses: {
        '200': {
          description: 'Successfully retrieved messages',
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  data: {
                    type: 'object',
                    properties: {
                      messages: { type: 'array', items: { $ref: '#/components/schemas/PhoneMessage' } },
                      nextCursor: {
                        type: 'string',
                        nullable: true,
                        description: 'Cursor for the next page, or null if there are no more results',
                      },
                      hasMore: { type: 'boolean', description: 'True if more results exist beyond this page' },
                    },
                    required: ['messages', 'nextCursor', 'hasMore'],
                  },
                },
                required: ['data'],
              },
            },
          },
        },
        '400': errorResponse(
          'Invalid cursor or threadId, a search parameter over its length limit or containing a NUL '
          + 'character, `tags` (texts have none), or a search parameter combined with grouped=true',
        ),
        '401': UNAUTHORIZED,
        '403': errorResponse('Forbidden - API key lacks required scope (sms_messages:read)'),
        '404': errorResponse('Phone inbox not found'),
      },
    },
  },
  '/api/v1/phoneInbox/{id}/messages/{messageId}': {
    get: {
      summary: 'Get a single text',
      description: 'Returns one text from a phone inbox. Requires API key with `sms_messages:read` scope.',
      operationId: 'getPhoneInboxMessage',
      tags: TAGS,
      security: SECURITY,
      parameters: [
        idParam,
        {
          name: 'messageId',
          in: 'path',
          description: 'The message ID',
          required: true,
          schema: { type: 'string', format: 'uuid' },
        },
      ],
      responses: {
        '200': {
          description: 'Successfully retrieved the message',
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: { data: { $ref: '#/components/schemas/PhoneMessage' } },
                required: ['data'],
              },
            },
          },
        },
        '401': UNAUTHORIZED,
        '403': errorResponse('Forbidden - API key lacks required scope (sms_messages:read)'),
        '404': errorResponse('Not found - no such inbox visible to this key, or no such message in it'),
      },
    },
  },
  '/api/v1/phoneInbox/{id}/otp': {
    get: {
      summary: 'Get the latest one-time code for a phone inbox',
      description:
        'Returns the most recently extracted one-time passcode (OTP) among the last 25 texts, with the '
        + 'text it came from. Requires API key with `sms_messages:read` scope — this is a read of '
        + 'extracted message content. Shares its lookup and arguments with the pibx_sms_get_latest_otp MCP tool. '
        + 'A code is extracted at ingest when its wording is recognised, and otherwise by enrichment shortly '
        + 'afterwards, so one can appear a moment after the text does.',
      operationId: 'getPhoneInboxOtp',
      tags: TAGS,
      security: SECURITY,
      parameters: [
        idParam,
        {
          name: 'from',
          in: 'query',
          description: 'Only consider texts whose sender contains this substring, e.g. "32665". Case-insensitive.',
          required: false,
          schema: { type: 'string', maxLength: 200 },
        },
        {
          name: 'withinMinutes',
          in: 'query',
          description:
            'How recent the code must be. Defaults to 15 minutes, because a stale code '
            + 'looks identical to a fresh one and will silently fail wherever it is used.',
          required: false,
          schema: { type: 'integer', minimum: 1, maximum: 1440, default: 15 },
        },
      ],
      responses: {
        '200': {
          description: 'Successfully retrieved the latest OTP',
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  data: {
                    type: 'object',
                    properties: {
                      otp: { type: 'string', example: '482913' },
                      message: { $ref: '#/components/schemas/PhoneMessage' },
                    },
                    required: ['otp', 'message'],
                  },
                },
                required: ['data'],
              },
            },
          },
        },
        '400': errorResponse('Bad request - withinMinutes out of range, or from over the length cap or containing a NUL character'),
        '401': UNAUTHORIZED,
        '403': errorResponse('Forbidden - API key lacks required scope (sms_messages:read)'),
        '404': errorResponse(
          'Not found - no such inbox visible to this key, or no text with an extracted OTP has arrived '
          + 'within withinMinutes. The message distinguishes a stale code (one exists but is older than the '
          + 'window) from none at all.',
        ),
      },
    },
  },
} as const

export const phoneSchemas = {
  PhoneInbox: {
    type: 'object',
    description: 'A phone number that receives texts',
    // Mirrors serializePublicPhoneInbox in lib/serializers/public/phone-inbox.ts.
    // userId, the provider id and capabilities are deliberately absent.
    properties: {
      id: { type: 'string', format: 'uuid' },
      organizationId: { type: 'string', format: 'uuid' },
      phoneNumber: { type: 'string', example: '+14155550123', description: 'E.164' },
      countryCode: { type: 'string', example: 'US' },
      status: {
        type: 'string',
        enum: ['pending', 'active'],
        description:
          '`active` receives texts. `pending` is being set up, or could not be cleanly released, and '
          + 'discards any text sent to it.',
      },
      createdAt: { type: 'string', format: 'date-time' },
      updatedAt: { type: 'string', format: 'date-time' },
    },
    required: ['id', 'organizationId', 'phoneNumber', 'countryCode', 'status', 'createdAt', 'updatedAt'],
  },
  PhoneMessage: {
    type: 'object',
    description: 'A text message received by a phone inbox',
    // Mirrors serializePublicPhoneMessage in lib/serializers/public/phone-inbox.ts.
    properties: {
      id: { type: 'string', format: 'uuid' },
      phoneInboxId: { type: 'string', format: 'uuid' },
      threadId: { type: 'string', example: '0197b8e0-6c1a-7a3e-8f10-2b4c5d6e7f80:32665' },
      from: {
        type: 'string',
        example: '32665',
        description:
          'The sender as presented: an E.164 number, a short code or an alphanumeric sender. Not '
          + 'always a phone number.',
      },
      to: { type: 'string', example: '+14155550123' },
      body: { type: 'string', example: 'Your Google verification code is 482913.' },
      mediaCount: {
        type: 'integer',
        description: 'How many MMS attachments arrived. Media is not stored, only counted.',
      },
      isRead: {
        type: 'boolean',
        description: 'Inbox-wide, not per-user: one shared flag set when anyone opens the thread in the dashboard.',
      },
      categories: {
        type: 'array',
        items: { type: 'string' },
        description: 'Categories assigned by enrichment. Empty until the text has been enriched. Matched by the `categories` parameter.',
      },
      extractedOtp: {
        type: 'string',
        nullable: true,
        example: '482913',
        description: 'One-time code parsed from the body, or null.',
      },
      createdAt: { type: 'string', format: 'date-time' },
      threadCount: {
        type: 'integer',
        description: 'Number of messages in the thread (present only in grouped mode)',
      },
    },
    required: [
      'id',
      'phoneInboxId',
      'threadId',
      'from',
      'to',
      'body',
      'mediaCount',
      'isRead',
      'categories',
      'extractedOtp',
      'createdAt',
    ],
  },
} as const
