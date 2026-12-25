-- SMS enrichment (#146): categories, link metadata and the "settled" marker,
-- mirroring EmailMessage. Existing rows keep empty categories, no metadata and no
-- enrichedAt; they are not backfilled.
ALTER TABLE "phone_messages"
  ADD COLUMN "categories" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN "metadata" JSONB,
  ADD COLUMN "enrichedAt" TIMESTAMPTZ(3);
