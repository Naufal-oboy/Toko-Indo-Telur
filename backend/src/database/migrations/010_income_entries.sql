-- Income recorded by hand, outside of receipts (e.g. selling used cartons). Paid receipts are counted from transactions.
CREATE TABLE income_entries (
  id BIGSERIAL PRIMARY KEY,
  entry_date DATE NOT NULL,
  description TEXT NOT NULL,
  category TEXT NOT NULL,
  amount NUMERIC(14, 2) NOT NULL,
  created_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT ck_income_entries_description CHECK (char_length(btrim(description)) BETWEEN 1 AND 200),
  CONSTRAINT ck_income_entries_category CHECK (char_length(btrim(category)) BETWEEN 1 AND 60),
  CONSTRAINT ck_income_entries_amount CHECK (amount > 0)
);

CREATE INDEX idx_income_entries_entry_date ON income_entries (entry_date DESC);
