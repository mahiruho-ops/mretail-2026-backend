-- Drop the old mode checks from 001_init.sql whatever Postgres named them, before adding 'card'.
DO $$
DECLARE
  constraint_row record;
BEGIN
  FOR constraint_row IN
    SELECT c.conrelid::regclass AS table_name, c.conname
    FROM pg_constraint c
    WHERE c.contype = 'c'
      AND c.conrelid IN ('payments'::regclass, 'receipts'::regclass)
      AND pg_get_constraintdef(c.oid) LIKE '%mode%'
      AND pg_get_constraintdef(c.oid) LIKE '%bank%'
  LOOP
    EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I', constraint_row.table_name, constraint_row.conname);
  END LOOP;
END;
$$;

ALTER TABLE payments
  ADD CONSTRAINT payments_mode_check CHECK (mode IN ('cash', 'upi', 'card', 'bank')),
  ADD COLUMN reference_no text CHECK (reference_no IS NULL OR (length(reference_no) BETWEEN 1 AND 100)),
  ADD COLUMN upi_id text CHECK (upi_id IS NULL OR (length(upi_id) BETWEEN 3 AND 100 AND upi_id ~ '^[^[:space:]@]+@[^[:space:]@]+$')),
  ADD COLUMN card_last4 char(4) CHECK (card_last4 IS NULL OR card_last4 ~ '^[0-9]{4}$'),
  ADD COLUMN card_network text CHECK (card_network IS NULL OR card_network IN ('visa', 'mastercard', 'rupay', 'amex', 'other')),
  ADD CONSTRAINT payments_details_mode_chk CHECK (
    (mode <> 'cash' OR (reference_no IS NULL AND upi_id IS NULL AND card_last4 IS NULL AND card_network IS NULL))
    AND (mode = 'upi' OR upi_id IS NULL)
    AND (mode = 'card' OR (card_last4 IS NULL AND card_network IS NULL))
  );

ALTER TABLE receipts
  ADD CONSTRAINT receipts_mode_check CHECK (mode IN ('cash', 'upi', 'card', 'bank')),
  ADD COLUMN reference_no text CHECK (reference_no IS NULL OR (length(reference_no) BETWEEN 1 AND 100)),
  ADD COLUMN upi_id text CHECK (upi_id IS NULL OR (length(upi_id) BETWEEN 3 AND 100 AND upi_id ~ '^[^[:space:]@]+@[^[:space:]@]+$')),
  ADD COLUMN card_last4 char(4) CHECK (card_last4 IS NULL OR card_last4 ~ '^[0-9]{4}$'),
  ADD COLUMN card_network text CHECK (card_network IS NULL OR card_network IN ('visa', 'mastercard', 'rupay', 'amex', 'other')),
  ADD CONSTRAINT receipts_details_mode_chk CHECK (
    (mode <> 'cash' OR (reference_no IS NULL AND upi_id IS NULL AND card_last4 IS NULL AND card_network IS NULL))
    AND (mode = 'upi' OR upi_id IS NULL)
    AND (mode = 'card' OR (card_last4 IS NULL AND card_network IS NULL))
  );
