import { spec as emailSpec } from './email-inboxes'
import { PHONE_TAG, phonePaths, phoneSchemas } from './phone-inboxes'

/**
 * The one published OpenAPI document: the email spec plus the read-only phone
 * routes (#148). Served by `app/api/docs`, exported to `sdk/openapi.json` by
 * `scripts/export-openapi-spec.ts`, and checked by route guard 6.
 *
 * `info.title` is left alone on purpose. SDK and docs-site naming derive from it,
 * so renaming it is a decision about those, not a side effect of adding paths.
 */
export const spec = {
  ...emailSpec,
  info: {
    ...emailSpec.info,
    description: 'Email and phone (SMS) inbox endpoints with API key support',
  },
  tags: [...emailSpec.tags, PHONE_TAG],
  paths: { ...emailSpec.paths, ...phonePaths },
  components: {
    ...emailSpec.components,
    schemas: { ...emailSpec.components.schemas, ...phoneSchemas },
    securitySchemes: {
      ApiKeyAuth: {
        ...emailSpec.components.securitySchemes.ApiKeyAuth,
        description:
          'API Key in Authorization header (Bearer token format). API keys must have appropriate scopes: '
          + 'email_inboxes:read for inbox listing, email_messages:read for message listing, '
          + 'sms_inboxes:read for phone inbox listing, sms_messages:read for text messages.',
      },
    },
  },
} as const
