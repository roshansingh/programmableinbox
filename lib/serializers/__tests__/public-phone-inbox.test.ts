import { describe, expect, it } from 'vitest'
import { serializePublicPhoneInbox, serializePublicPhoneMessage } from '../public/phone-inbox'

const INBOX_ROW = {
  id: 'pin_1',
  organizationId: 'org_1',
  userId: 'user_1',
  phoneNumber: '+14155550123',
  countryCode: 'US',
  status: 'active' as const,
  providerId: 'PN123',
  capabilities: { sms: true },
  deletedAt: null,
  createdAt: new Date('2026-12-01T00:00:00.000Z'),
  updatedAt: new Date('2026-12-02T00:00:00.000Z'),
}

const MESSAGE_ROW = {
  id: 'msg_1',
  phoneInboxId: 'pin_1',
  organizationId: 'org_1',
  from: '32665',
  to: '+14155550123',
  body: 'Your Google verification code is 482913.',
  mediaCount: 0,
  externalId: 'SM123',
  threadId: 'pin_1:32665',
  extractedOtp: '482913',
  categories: ['Security'],
  metadata: { links: [], timestamps: [] },
  enrichedAt: new Date('2026-12-03T00:00:00.000Z'),
  isRead: false,
  createdAt: new Date('2026-12-03T00:00:00.000Z'),
  deletedAt: null,
}

describe('serializePublicPhoneInbox', () => {
  it('matches the published contract', () => {
    expect(serializePublicPhoneInbox(INBOX_ROW)).toMatchInlineSnapshot(`
      {
        "countryCode": "US",
        "createdAt": "2026-12-01T00:00:00.000Z",
        "id": "pin_1",
        "organizationId": "org_1",
        "phoneNumber": "+14155550123",
        "status": "active",
        "updatedAt": "2026-12-02T00:00:00.000Z",
      }
    `)
  })

  it('does not publish who bought the number or the provider id', () => {
    const keys = Object.keys(serializePublicPhoneInbox(INBOX_ROW))
    expect(keys).not.toContain('userId')
    expect(keys).not.toContain('providerId')
    expect(keys).not.toContain('capabilities')
  })
})

describe('serializePublicPhoneMessage', () => {
  it('matches the published contract', () => {
    expect(serializePublicPhoneMessage(MESSAGE_ROW)).toMatchInlineSnapshot(`
      {
        "body": "Your Google verification code is 482913.",
        "categories": [
          "Security",
        ],
        "createdAt": "2026-12-03T00:00:00.000Z",
        "extractedOtp": "482913",
        "from": "32665",
        "id": "msg_1",
        "isRead": false,
        "mediaCount": 0,
        "phoneInboxId": "pin_1",
        "threadId": "pin_1:32665",
        "to": "+14155550123",
      }
    `)
  })

  it('does not publish provider ids, organization, link metadata or worker state', () => {
    const keys = Object.keys(serializePublicPhoneMessage(MESSAGE_ROW))
    for (const hidden of ['externalId', 'organizationId', 'metadata', 'enrichedAt', 'deletedAt']) {
      expect(keys).not.toContain(hidden)
    }
  })

  it('adds threadCount only for a grouped row', () => {
    const grouped = serializePublicPhoneMessage({ ...MESSAGE_ROW, threadCount: 3, unreadCount: 2 })
    expect(grouped).toMatchObject({ threadCount: 3 })
    // unreadCount is the dashboard's: read state is inbox-wide, not part of this contract.
    expect(Object.keys(grouped)).not.toContain('unreadCount')

    expect(Object.keys(serializePublicPhoneMessage(MESSAGE_ROW))).not.toContain('threadCount')
  })
})
