-- A posted sale for the cash customer must be fully paid in the same transaction.
-- Receipts are posted before the invoice status flips to posted.

CREATE FUNCTION assert_cash_customer_sale_paid() RETURNS trigger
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

  IF NEW.credit_to_apply <> 0 THEN
    RAISE EXCEPTION 'cash customer sale must be fully paid';
  END IF;

  SELECT COALESCE(sum(amount), 0) INTO paid
  FROM receipts
  WHERE sale_invoice_id = NEW.id AND status = 'posted';

  IF paid IS DISTINCT FROM NEW.grand_total THEN
    RAISE EXCEPTION 'cash customer sale must be fully paid';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER sale_invoices_cash_customer_paid
BEFORE UPDATE OF status ON sale_invoices
FOR EACH ROW EXECUTE FUNCTION assert_cash_customer_sale_paid();
