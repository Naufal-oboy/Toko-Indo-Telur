-- Perbaiki logika tiga nilai SQL pada ck_transactions_payment_state agar
-- receipt berstatus paid atau partial wajib memiliki payment_method non-null.

ALTER TABLE transactions
  DROP CONSTRAINT ck_transactions_payment_state,
  ADD CONSTRAINT ck_transactions_payment_state
    CHECK (
      (payment_status = 'unpaid' AND payment_method IS NULL AND paid_at IS NULL)
      OR
      (payment_status IN ('paid', 'partial') AND payment_method IS NOT NULL AND payment_method IN ('cash', 'transfer'))
    );
