import { describe, it, expect } from 'vitest'
import { categoryBadgeClassName, hasMetadataContent } from '../enrichment-display'

describe('categoryBadgeClassName', () => {
  it('gives Urgent and Security their warning tints', () => {
    expect(categoryBadgeClassName('Urgent')).toBe('border-destructive/40 bg-destructive/10 text-destructive')
    expect(categoryBadgeClassName('Security')).toBe('border-warning/40 bg-warning/10 text-warning')
  })

  it('gives every other category a stable palette slot by its position', () => {
    expect(categoryBadgeClassName('Primary')).toBe('border-chart-1/40 bg-chart-1/10 text-chart-1')
    expect(categoryBadgeClassName('Promotions')).toBe('border-chart-2/40 bg-chart-2/10 text-chart-2')
  })

  it('falls back to the first slot for an unknown category', () => {
    expect(categoryBadgeClassName('Nope')).toBe('border-chart-1/40 bg-chart-1/10 text-chart-1')
  })
})

describe('hasMetadataContent', () => {
  it('is false for null, a non-object and an empty shell', () => {
    expect(hasMetadataContent(null)).toBe(false)
    expect(hasMetadataContent('x')).toBe(false)
    expect(hasMetadataContent({ links: [], timestamps: [] })).toBe(false)
  })

  it('is true with a link or a timestamp', () => {
    expect(hasMetadataContent({ links: [{ url: 'https://a.example' }], timestamps: [] })).toBe(true)
    expect(hasMetadataContent({ links: [], timestamps: ['9am'] })).toBe(true)
  })
})
