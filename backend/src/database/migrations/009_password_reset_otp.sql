-- WhatsApp number in international digits without "+", e.g. 6281234567890.
ALTER TABLE users ADD COLUMN phone TEXT UNIQUE CONSTRAINT users_phone_format CHECK (phone ~ '^62[0-9]{8,13}$');

-- One-time codes for "forgot password". Only a scrypt hash of each code is stored.
CREATE TABLE password_reset_codes (
  id BIGSERIAL PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  code_hash TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL,
  used_at TIMESTAMPTZ
);

CREATE INDEX password_reset_codes_user_id_idx ON password_reset_codes (user_id, created_at DESC);
