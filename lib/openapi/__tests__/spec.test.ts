import { describe, expect, it } from 'vitest'
import { spec } from '../spec'

type Operation = {
  operationId: string
  tags: string[]
  description: string
  security: unknown[]
  parameters?: Array<{ name: string; in: string }>
}
type Paths = Record<string, Record<string, Operation>>

const paths = spec.paths as unknown as Paths
const PHONE_PATHS = [
  '/api/v1/phoneInbox',
  '/api/v1/phoneInbox/{id}',
  '/api/v1/phoneInbox/{id}/messages',
  '/api/v1/phoneInbox/{id}/messages/{messageId}',
  '/api/v1/phoneInbox/{id}/otp',
]

describe('merged OpenAPI spec (#148)', () => {
  it('documents the five phone routes, read-only, beside the email ones', () => {
    for (const path of PHONE_PATHS) {
      expect(Object.keys(paths[path] ?? {})).toEqual(['get'])
    }
    expect(Object.keys(paths).filter((p) => p.startsWith('/api/v1/emailInbox'))).toHaveLength(5)
  })

  it('keeps every path under /api/v1', () => {
    for (const path of Object.keys(paths)) expect(path.startsWith('/api/v1')).toBe(true)
  })

  it('gives every operation a unique id, so generated SDK methods cannot collide', () => {
    const ids = Object.values(paths).flatMap((methods) => Object.values(methods).map((op) => op.operationId))
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('declares the Phone Inboxes tag and uses only declared tags', () => {
    const declared = spec.tags.map((tag) => tag.name)
    expect(declared).toContain('Phone Inboxes')

    for (const methods of Object.values(paths)) {
      for (const op of Object.values(methods)) {
        for (const tag of op.tags) expect(declared).toContain(tag)
      }
    }
  })

  it('requires an API key on every phone operation and names the scope it needs', () => {
    const scopeFor: Record<string, string> = {
      '/api/v1/phoneInbox': 'sms_inboxes:read',
      '/api/v1/phoneInbox/{id}': 'sms_inboxes:read',
      '/api/v1/phoneInbox/{id}/messages': 'sms_messages:read',
      '/api/v1/phoneInbox/{id}/messages/{messageId}': 'sms_messages:read',
      '/api/v1/phoneInbox/{id}/otp': 'sms_messages:read',
    }
    for (const path of PHONE_PATHS) {
      const op = paths[path].get
      expect(op.security).toEqual([{ ApiKeyAuth: [] }])
      expect(op.description).toContain(`\`${scopeFor[path]}\``)
    }
  })

  it('documents no tags filter on phone messages, which have none', () => {
    const names = (paths['/api/v1/phoneInbox/{id}/messages'].get.parameters ?? []).map((p) => p.name)
    expect(names).toEqual(expect.arrayContaining(['limit', 'cursor', 'threadId', 'grouped', 'q', 'from', 'categories']))
    expect(names).not.toContain('tags')
  })

  it('resolves every $ref against components.schemas', () => {
    const json = JSON.stringify(spec)
    const refs = [...json.matchAll(/"\$ref":"#\/components\/schemas\/([A-Za-z0-9_]+)"/g)].map((m) => m[1])
    expect(refs.length).toBeGreaterThan(0)

    const schemas = Object.keys(spec.components.schemas)
    for (const ref of new Set(refs)) expect(schemas).toContain(ref)
  })

  it('mirrors the public serializers field for field', () => {
    const schemas = spec.components.schemas as unknown as Record<string, { properties: object }>
    expect(Object.keys(schemas.PhoneInbox.properties).sort()).toEqual([
      'countryCode',
      'createdAt',
      'id',
      'organizationId',
      'phoneNumber',
      'status',
      'updatedAt',
    ])
    expect(Object.keys(schemas.PhoneMessage.properties).sort()).toEqual([
      'body',
      'categories',
      'createdAt',
      'extractedOtp',
      'from',
      'id',
      'isRead',
      'mediaCount',
      'phoneInboxId',
      'threadCount',
      'threadId',
      'to',
    ])
  })
})
