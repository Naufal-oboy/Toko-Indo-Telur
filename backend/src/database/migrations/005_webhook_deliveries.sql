-- Persistent webhook delivery outbox and idempotency tracking.
-- Ensures duplicate webhook deliveries never re-invoke AI or double-send replies,
-- and distinguishes pending (retryable), sent, failed (definitive), and unknown (timeout).

CREATE TABLE IF NOT EXISTS webhook_deliveries (
  id BIGSERIAL PRIMARY KEY,
  provider VARCHAR(32) NOT NULL,
  external_message_id VARCHAR(255) NOT NULL,
  channel VARCHAR(64) NOT NULL DEFAULT 'whatsapp_test',
  recipient_hash VARCHAR(64),
  recipient_ref TEXT,
  detected_intent VARCHAR(32),
  ai_source VARCHAR(32),
  reply_text TEXT,
  processing_status VARCHAR(16) NOT NULL DEFAULT 'processing',
  delivery_status VARCHAR(16) NOT NULL DEFAULT 'processing',
  failure_kind VARCHAR(32),
  outbound_message_id VARCHAR(255),
  attempt_count INTEGER NOT NULL DEFAULT 0,
  last_http_status INTEGER,
  last_error_code VARCHAR(64),
  last_error_message TEXT,
  last_attempt_at TIMESTAMPTZ,
  sent_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_webhook_deliveries_provider_msg UNIQUE (provider, external_message_id),
  CONSTRAINT ck_webhook_deliveries_provider
    CHECK (provider IN ('meta_whatsapp', 'twilio_whatsapp', 'simulator')),
  CONSTRAINT ck_webhook_deliveries_external_id_not_blank
    CHECK (BTRIM(external_message_id) <> ''),
  CONSTRAINT ck_webhook_deliveries_processing_status
    CHECK (processing_status IN ('processing', 'ready', 'failed')),
  CONSTRAINT ck_webhook_deliveries_delivery_status
    CHECK (delivery_status IN ('pending', 'processing', 'sent', 'failed', 'unknown')),
  CONSTRAINT ck_webhook_deliveries_failure_kind
    CHECK (
      failure_kind IS NULL
      OR failure_kind IN ('temporary', 'definitive', 'ambiguous_timeout')
    ),
  CONSTRAINT ck_webhook_deliveries_attempt_nonnegative CHECK (attempt_count >= 0)
);

CREATE TRIGGER trg_webhook_deliveries_set_updated_at
BEFORE UPDATE ON webhook_deliveries
FOR EACH ROW EXECUTE FUNCTION toko_indo_telur_set_updated_at();

CREATE INDEX IF NOT EXISTS idx_webhook_deliveries_status_updated
  ON webhook_deliveries (delivery_status, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_webhook_deliveries_created_at
  ON webhook_deliveries (created_at);
