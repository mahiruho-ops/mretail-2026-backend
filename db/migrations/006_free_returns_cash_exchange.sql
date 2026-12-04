-- A goods return of a free (rate 0) line moves stock at zero value. Only a price cut (qty 0) must carry value.

ALTER TABLE credit_note_lines DROP CONSTRAINT credit_note_lines_taxable_value_check;
ALTER TABLE credit_note_lines ADD CONSTRAINT credit_note_lines_taxable_value_check
  CHECK (taxable_value >= 0 AND (qty > 0 OR taxable_value > 0));

ALTER TABLE debit_note_lines DROP CONSTRAINT debit_note_lines_taxable_value_check;
ALTER TABLE debit_note_lines ADD CONSTRAINT debit_note_lines_taxable_value_check
  CHECK (taxable_value >= 0 AND (qty > 0 OR taxable_value > 0));

-- A cash-customer sale may use cash-customer credit (a counter exchange), but must still leave no due.

CREATE OR REPLACE FUNCTION assert_cash_customer_sale_paid() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  cash boolean;
  paid numeric(14, 2);
BEGIN
  IF NEW.status IS DISTINCT FROM 'posted' OR OLD.status = 'posted' THEN
    RETURN NEW;
  END IF;

  SELECT is_cash INTO cash FROM customers WHERE id = NEW.customer_id;
  IF cash IS NOT TRUE THEN
    RETURN NEW;
  END IF;

  SELECT COALESCE(sum(amount), 0) INTO paid
  FROM receipts
  WHERE sale_invoice_id = NEW.id AND status = 'posted';

  IF paid + NEW.credit_to_apply IS DISTINCT FROM NEW.grand_total THEN
    RAISE EXCEPTION 'cash customer sale must be fully paid';
  END IF;

  RETURN NEW;
END;
$$;
