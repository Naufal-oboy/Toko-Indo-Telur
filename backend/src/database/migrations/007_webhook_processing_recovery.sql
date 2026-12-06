-- Stage-specific leases prevent crashed workers from blocking recovery forever.
-- PostgreSQL time is authoritative for all lease comparisons and transitions.

ALTER TABLE webhook_deliveries
  ADD COLUMN IF NOT EXISTS processing_started_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS processing_lease_expires_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS processing_claim_token UUID,
  ADD COLUMN IF NOT EXISTS delivery_started_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS delivery_lease_expires_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS delivery_claim_token UUID;

CREATE INDEX IF NOT EXISTS idx_webhook_deliveries_processing_lease
  ON webhook_deliveries (processing_status, processing_lease_expires_at)
  WHERE processing_status = 'processing';

CREATE INDEX IF NOT EXISTS idx_webhook_deliveries_delivery_lease
  ON webhook_deliveries (delivery_status, delivery_lease_expires_at)
  WHERE delivery_status = 'processing';