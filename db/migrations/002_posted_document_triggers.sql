CREATE FUNCTION prevent_posted_header_change() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status = 'posted' THEN
    RAISE EXCEPTION '% is posted and cannot be changed', TG_TABLE_NAME;
  END IF;

  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$;

CREATE FUNCTION assert_parent_not_posted(row_data record, parent_table text, parent_column text)
RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  parent_status doc_status;
BEGIN
  EXECUTE format(
    'SELECT status FROM %I WHERE id = ($1).%I',
    parent_table,
    parent_column
  )
  INTO parent_status
  USING row_data;

  IF parent_status = 'posted' THEN
    RAISE EXCEPTION 'lines of a posted document cannot be changed';
  END IF;
END;
$$;

CREATE FUNCTION prevent_posted_line_change() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP <> 'INSERT' THEN
    PERFORM assert_parent_not_posted(OLD, TG_ARGV[0], TG_ARGV[1]);
  END IF;
  IF TG_OP <> 'DELETE' THEN
    PERFORM assert_parent_not_posted(NEW, TG_ARGV[0], TG_ARGV[1]);
  END IF;

  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$;

CREATE FUNCTION prevent_stock_lot_change() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'stock lots cannot be deleted';
  END IF;

  IF NEW.id IS DISTINCT FROM OLD.id
    OR NEW.product_id IS DISTINCT FROM OLD.product_id
    OR NEW.purchase_line_id IS DISTINCT FROM OLD.purchase_line_id
    OR NEW.opening_stock_line_id IS DISTINCT FROM OLD.opening_stock_line_id
    OR NEW.batch_no IS DISTINCT FROM OLD.batch_no
    OR NEW.expiry_date IS DISTINCT FROM OLD.expiry_date
    OR NEW.unit_cost IS DISTINCT FROM OLD.unit_cost
    OR NEW.hsn IS DISTINCT FROM OLD.hsn
    OR NEW.gst_percent IS DISTINCT FROM OLD.gst_percent
    OR NEW.created_at IS DISTINCT FROM OLD.created_at
  THEN
    RAISE EXCEPTION 'only qty_on_hand may change on a stock lot';
  END IF;

  RETURN NEW;
END;
$$;

CREATE FUNCTION prevent_credit_application_change() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% cannot be changed', TG_TABLE_NAME;
END;
$$;

CREATE TRIGGER opening_stocks_posted
BEFORE UPDATE OR DELETE ON opening_stocks
FOR EACH ROW EXECUTE FUNCTION prevent_posted_header_change();

CREATE TRIGGER purchase_bills_posted
BEFORE UPDATE OR DELETE ON purchase_bills
FOR EACH ROW EXECUTE FUNCTION prevent_posted_header_change();

CREATE TRIGGER payments_posted
BEFORE UPDATE OR DELETE ON payments
FOR EACH ROW EXECUTE FUNCTION prevent_posted_header_change();

CREATE TRIGGER debit_notes_posted
BEFORE UPDATE OR DELETE ON debit_notes
FOR EACH ROW EXECUTE FUNCTION prevent_posted_header_change();

CREATE TRIGGER sale_invoices_posted
BEFORE UPDATE OR DELETE ON sale_invoices
FOR EACH ROW EXECUTE FUNCTION prevent_posted_header_change();

CREATE TRIGGER receipts_posted
BEFORE UPDATE OR DELETE ON receipts
FOR EACH ROW EXECUTE FUNCTION prevent_posted_header_change();

CREATE TRIGGER credit_notes_posted
BEFORE UPDATE OR DELETE ON credit_notes
FOR EACH ROW EXECUTE FUNCTION prevent_posted_header_change();

CREATE TRIGGER opening_stock_lines_posted
BEFORE INSERT OR UPDATE OR DELETE ON opening_stock_lines
FOR EACH ROW EXECUTE FUNCTION prevent_posted_line_change('opening_stocks', 'opening_stock_id');

CREATE TRIGGER purchase_lines_posted
BEFORE INSERT OR UPDATE OR DELETE ON purchase_lines
FOR EACH ROW EXECUTE FUNCTION prevent_posted_line_change('purchase_bills', 'purchase_bill_id');

CREATE TRIGGER debit_note_lines_posted
BEFORE INSERT OR UPDATE OR DELETE ON debit_note_lines
FOR EACH ROW EXECUTE FUNCTION prevent_posted_line_change('debit_notes', 'debit_note_id');

CREATE TRIGGER sale_lines_posted
BEFORE INSERT OR UPDATE OR DELETE ON sale_lines
FOR EACH ROW EXECUTE FUNCTION prevent_posted_line_change('sale_invoices', 'sale_invoice_id');

CREATE TRIGGER credit_note_lines_posted
BEFORE INSERT OR UPDATE OR DELETE ON credit_note_lines
FOR EACH ROW EXECUTE FUNCTION prevent_posted_line_change('credit_notes', 'credit_note_id');

CREATE TRIGGER stock_lots_frozen
BEFORE UPDATE OR DELETE ON stock_lots
FOR EACH ROW EXECUTE FUNCTION prevent_stock_lot_change();

CREATE TRIGGER purchase_credit_applications_frozen
BEFORE UPDATE OR DELETE ON purchase_credit_applications
FOR EACH ROW EXECUTE FUNCTION prevent_credit_application_change();

CREATE TRIGGER sale_credit_applications_frozen
BEFORE UPDATE OR DELETE ON sale_credit_applications
FOR EACH ROW EXECUTE FUNCTION prevent_credit_application_change();
