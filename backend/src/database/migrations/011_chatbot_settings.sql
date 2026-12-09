-- Persistent owner-controlled chatbot settings.
-- The singleton row is intentionally left empty so the application can use
-- CHATBOT_AUTO_REPLY_STOCK_ENABLED when no setting has been saved yet.

CREATE TABLE chatbot_settings (
  id SMALLINT PRIMARY KEY CHECK (id = 1),
  auto_reply_stock_enabled BOOLEAN NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
