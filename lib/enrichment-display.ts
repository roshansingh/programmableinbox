import { EMAIL_CATEGORIES, type EmailCategory } from '@/lib/llm/types'

/** Shared by the email and phone inboxes so a category is the same colour in both. */

const CATEGORY_TINTS = [
  'border-chart-1/40 bg-chart-1/10 text-chart-1',
  'border-chart-2/40 bg-chart-2/10 text-chart-2',
  'border-chart-3/40 bg-chart-3/10 text-chart-3',
  'border-chart-4/40 bg-chart-4/10 text-chart-4',
  'border-chart-5/40 bg-chart-5/10 text-chart-5',
] as const

/**
 * Urgent and Security are the two categories worth a signal beyond identity,
 * so they get the same warning/destructive tints as everywhere else in the
 * app rather than a slot in the rotation. Every other category gets a stable
 * slot in the chart palette, fixed by its position in EMAIL_CATEGORIES so a
 * given category is always the same color regardless of what else is on
 * screen. `variant="secondary"` alone is invisible in dark mode, since
 * --secondary and --card resolve to the same value there.
 */
const CATEGORY_OVERRIDES: Partial<Record<string, string>> = {
  Urgent: 'border-destructive/40 bg-destructive/10 text-destructive',
  Security: 'border-warning/40 bg-warning/10 text-warning',
}

export function categoryBadgeClassName(category: string): string {
  const override = CATEGORY_OVERRIDES[category]
  if (override) return override
  const index = EMAIL_CATEGORIES.indexOf(category as EmailCategory)
  return CATEGORY_TINTS[(index < 0 ? 0 : index) % CATEGORY_TINTS.length]
}

/**
 * `metadata` is populated deterministically for every message at ingestion
 * time (`{ links, timestamps: [] }`), so a bare non-null check is no longer a
 * useful signal for "this message has enrichment data" — it's true for every
 * message. Check for actual content instead.
 */
export function hasMetadataContent(metadata: unknown): boolean {
  if (typeof metadata !== 'object' || metadata === null) return false
  const m = metadata as { links?: unknown; timestamps?: unknown }
  return (Array.isArray(m.links) && m.links.length > 0) || (Array.isArray(m.timestamps) && m.timestamps.length > 0)
}
