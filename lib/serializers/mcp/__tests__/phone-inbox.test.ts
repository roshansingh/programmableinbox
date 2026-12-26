import { describe, expect, it } from 'vitest'
import { MAX_DETAIL_BODY_LENGTH, SNIPPET_LENGTH } from '../email-inbox'
import {
  serializeMcpPhoneInbox,
  serializeMcpPhoneMessageConcise,
  serializeMcpPhoneMessageDetailed,
} from '../phone-inbox'

const INBOX = {
  id: 'pin_1',
  organizationId: 'org_1',
  userId: 'user_1',
  phoneNumber: '+14155550123',
  countryCode: 'US',
  status: 'active' as const,
  providerId: 'PN1',
  capabilities: { sms: true },
  createdAt: new Date('2026-12-01T00:00:00.000Z'),
  updatedAt: new Date('2026-12-02T00:00:00.000Z'),
}

function message(overrides: Record<string, unknown> = {}) {
  return {
    id: 'msg_1',
    phoneInboxId: 'pin_1',
    threadId: 'pin_1:32665',
    from: '32665',
    to: '+14155550123',
    body: 'Your Google verification code is 482913.',
    mediaCount: 0,
    isRead: false,
    categories: ['Security'],
    extractedOtp: '482913',
    metadata: { links: [], timestamps: [] },
    createdAt: new Date('2026-12-03T00:00:00.000Z'),
    ...overrides,
  }
}

describe('serializeMcpPhoneInbox', () => {
  it('returns what a model needs to pick a number, and nothing internal', () => {
    expect(serializeMcpPhoneInbox(INBOX)).toEqual({
      id: 'pin_1',
      phoneNumber: '+14155550123',
      countryCode: 'US',
      status: 'active',
      createdAt: '2026-12-01T00:00:00.000Z',
    })
  })
})

describe('serializeMcpPhoneMessageConcise', () => {
  it('surfaces the one-time code in the list shape, so a scan finds it without opening anything', () => {
    expect(serializeMcpPhoneMessageConcise(message())).toEqual({
      id: 'msg_1',
      threadId: 'pin_1:32665',
      from: '32665',
      to: '+14155550123',
      createdAt: '2026-12-03T00:00:00.000Z',
      isRead: false,
      mediaCount: 0,
      categories: ['Security'],
      extractedOtp: '482913',
      snippet: 'Your Google verification code is 482913.',
      hasMoreBody: false,
    })
  })

  it('truncates a long body with a marker, and says so', () => {
    const body = 'x'.repeat(SNIPPET_LENGTH + 50)
    const out = serializeMcpPhoneMessageConcise(message({ body }))

    expect(out.hasMoreBody).toBe(true)
    expect(out.snippet).toContain('[truncated, 50 more characters')
    // Points at this channel's tool, not email's.
    expect(out.snippet).toContain('pibx_sms_get_message')
  })

  it('carries threadCount only on a grouped row, and never link metadata', () => {
    const grouped = serializeMcpPhoneMessageConcise(message({ threadCount: 4, unreadCount: 2 }))
    expect(grouped).toMatchObject({ threadCount: 4 })
    expect(Object.keys(grouped)).not.toContain('unreadCount')
    expect(Object.keys(grouped)).not.toContain('metadata')
    expect(Object.keys(serializeMcpPhoneMessageConcise(message()))).not.toContain('threadCount')
  })
})

describe('serializeMcpPhoneMessageDetailed', () => {
  it('returns the body instead of a snippet', () => {
    const out = serializeMcpPhoneMessageDetailed(message())
    expect(out.body).toBe('Your Google verification code is 482913.')
    expect(Object.keys(out)).not.toContain('snippet')
    expect(Object.keys(out)).not.toContain('hasMoreBody')
  })

  it('caps the body and marks the cut', () => {
    const out = serializeMcpPhoneMessageDetailed(message({ body: 'y'.repeat(MAX_DETAIL_BODY_LENGTH + 10) }))
    expect(out.body).toContain('[truncated, 10 more characters')
  })
})
