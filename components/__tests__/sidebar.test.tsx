import { describe, expect, it, vi } from 'vitest'
import { render, screen } from '@/test/test-utils'
import { Sidebar } from '@/components/sidebar'
import type { User, OrganizationPlan } from '@/lib/api/auth.api'

const mockUser = vi.hoisted(() => ({ current: null as User | null }))
const mockPlan = vi.hoisted(() => ({ current: null as OrganizationPlan | null }))

vi.mock('@/components/auth-provider', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/components/auth-provider')>()
  return {
    ...actual,
    useAuth: () => ({
      user: mockUser.current,
      organizationId: mockUser.current?.organizations?.[0]?.id ?? null,
      plan: mockPlan.current,
      isLoading: false,
      isAuthenticated: !!mockUser.current,
      refreshUser: vi.fn(),
    }),
  }
})

function makeUser(overrides: Partial<User> = {}): User {
  return {
    id: 'user_1',
    email: 'roshan@example.com',
    firstName: 'Roshan',
    lastName: 'Singh',
    emailVerified: true,
    organizations: [
      {
        id: 'org_1',
        name: 'Roshan Singh',
        slug: 'roshan-singh',
        role: 'owner',
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      },
    ],
    ...overrides,
  }
}

describe('Sidebar', () => {
  it('renders the signed-in user name, email and initials in the footer', () => {
    mockUser.current = makeUser()
    render(<Sidebar />)

    expect(screen.getByText('Roshan Singh', { selector: 'p' })).toBeInTheDocument()
    expect(screen.getByText('roshan@example.com')).toBeInTheDocument()
    expect(screen.getByText('RS')).toBeInTheDocument()
  })

  it('never renders placeholder identity data', () => {
    mockUser.current = makeUser()
    render(<Sidebar />)

    expect(screen.queryByText('John Doe')).not.toBeInTheDocument()
    expect(screen.queryByText('john@example.com')).not.toBeInTheDocument()
  })

  it('falls back to the email local part when the user has no name', () => {
    mockUser.current = makeUser({ firstName: undefined, lastName: undefined })
    render(<Sidebar />)

    expect(screen.getByText('roshan', { selector: 'p' })).toBeInTheDocument()
    expect(screen.getByText('RO')).toBeInTheDocument()
  })

  it('renders the organization name from the user payload', () => {
    mockUser.current = makeUser({
      organizations: [
        {
          id: 'org_2',
          name: 'Acme Inc',
          slug: 'acme-inc',
          role: 'owner',
          createdAt: '2026-01-01T00:00:00.000Z',
          updatedAt: '2026-01-01T00:00:00.000Z',
        },
      ],
    })
    render(<Sidebar />)

    expect(screen.getByText('Acme Inc')).toBeInTheDocument()
  })

  it('shows a skeleton instead of fake data while the user is loading', () => {
    mockUser.current = null
    render(<Sidebar />)

    expect(screen.queryByText('John Doe')).not.toBeInTheDocument()
    expect(screen.getByText('Dashboard')).toBeInTheDocument()
  })

  describe('SMS link', () => {
    it('links to the phone number list, directly below Emails', () => {
      mockUser.current = makeUser()
      mockPlan.current = null
      render(<Sidebar />)

      expect(screen.getByText('SMS').closest('a')).toHaveAttribute('href', '/phones')
      const labels = screen.getAllByRole('link').map((link) => link.textContent)
      expect(labels.indexOf('SMS')).toBe(labels.indexOf('Emails') + 1)
    })
  })

  describe('Billing link', () => {
    /** No plan means COMMERCIAL_ENABLED is off — self-hosted has nothing to bill. */
    it('is absent when the organization has no plan', () => {
      mockUser.current = makeUser()
      mockPlan.current = null
      render(<Sidebar />)

      expect(screen.queryByText('Billing')).not.toBeInTheDocument()
    })

    it('links to /billing when the organization has a plan', () => {
      mockUser.current = makeUser()
      mockPlan.current = { code: 'free', name: 'Free', limits: {} as never }
      render(<Sidebar />)

      expect(screen.getByText('Billing').closest('a')).toHaveAttribute('href', '/billing')
    })

    it('sits directly above Settings', () => {
      mockUser.current = makeUser()
      mockPlan.current = { code: 'free', name: 'Free', limits: {} as never }
      render(<Sidebar />)

      const labels = screen.getAllByRole('link').map((link) => link.textContent)
      expect(labels.indexOf('Billing')).toBe(labels.indexOf('Settings') - 1)
    })
  })

  describe('Support link', () => {
    /** Self-hosted (no plan) has no company-run support inbox to send users to. */
    it('is absent when the organization has no plan', () => {
      mockUser.current = makeUser()
      mockPlan.current = null
      render(<Sidebar />)

      expect(screen.queryByText('Support')).not.toBeInTheDocument()
    })

    it('links to /support when the organization has a plan', () => {
      mockUser.current = makeUser()
      mockPlan.current = { code: 'free', name: 'Free', limits: {} as never }
      render(<Sidebar />)

      expect(screen.getByText('Support').closest('a')).toHaveAttribute('href', '/support')
    })

    it('sits directly below Settings', () => {
      mockUser.current = makeUser()
      mockPlan.current = { code: 'free', name: 'Free', limits: {} as never }
      render(<Sidebar />)

      const labels = screen.getAllByRole('link').map((link) => link.textContent)
      expect(labels.indexOf('Support')).toBe(labels.indexOf('Settings') + 1)
    })
  })
})
