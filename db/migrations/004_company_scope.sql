-- A document can only point at parties, products, units, and lots of its own company.
-- Partial doc_no and GSTIN indexes do not cover a full list by company_id.

CREATE INDEX customers_company_idx ON customers (company_id);
CREATE INDEX suppliers_company_idx ON suppliers (company_id);
CREATE INDEX opening_stocks_company_idx ON opening_stocks (company_id);
CREATE INDEX purchase_bills_company_idx ON purchase_bills (company_id);
CREATE INDEX payments_company_idx ON payments (company_id);
CREATE INDEX debit_notes_company_idx ON debit_notes (company_id);
CREATE INDEX sale_invoices_company_idx ON sale_invoices (company_id);
CREATE INDEX receipts_company_idx ON receipts (company_id);
CREATE INDEX credit_notes_company_idx ON credit_notes (company_id);

CREATE FUNCTION assert_supplier_company() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  PERFORM 1 FROM suppliers WHERE id = NEW.supplier_id AND company_id = NEW.company_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'supplier must belong to this company';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER purchase_bills_supplier_company
BEFORE INSERT OR UPDATE OF company_id, supplier_id ON purchase_bills
FOR EACH ROW EXECUTE FUNCTION assert_supplier_company();

CREATE TRIGGER debit_notes_supplier_company
BEFORE INSERT OR UPDATE OF company_id, supplier_id ON debit_notes
FOR EACH ROW EXECUTE FUNCTION assert_supplier_company();

CREATE FUNCTION assert_customer_company() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  PERFORM 1 FROM customers WHERE id = NEW.customer_id AND company_id = NEW.company_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'customer must belong to this company';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER sale_invoices_customer_company
BEFORE INSERT OR UPDATE OF company_id, customer_id ON sale_invoices
FOR EACH ROW EXECUTE FUNCTION assert_customer_company();

CREATE TRIGGER credit_notes_customer_company
BEFORE INSERT OR UPDATE OF company_id, customer_id ON credit_notes
FOR EACH ROW EXECUTE FUNCTION assert_customer_company();

CREATE FUNCTION assert_purchase_bill_company() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  PERFORM 1 FROM purchase_bills WHERE id = NEW.purchase_bill_id AND company_id = NEW.company_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'purchase bill must belong to this company';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER payments_bill_company
BEFORE INSERT OR UPDATE OF company_id, purchase_bill_id ON payments
FOR EACH ROW EXECUTE FUNCTION assert_purchase_bill_company();

CREATE TRIGGER debit_notes_bill_company
BEFORE INSERT OR UPDATE OF company_id, purchase_bill_id ON debit_notes
FOR EACH ROW EXECUTE FUNCTION assert_purchase_bill_company();

CREATE FUNCTION assert_sale_invoice_company() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  PERFORM 1 FROM sale_invoices WHERE id = NEW.sale_invoice_id AND company_id = NEW.company_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'sale invoice must belong to this company';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER receipts_invoice_company
BEFORE INSERT OR UPDATE OF company_id, sale_invoice_id ON receipts
FOR EACH ROW EXECUTE FUNCTION assert_sale_invoice_company();

CREATE TRIGGER credit_notes_invoice_company
BEFORE INSERT OR UPDATE OF company_id, sale_invoice_id ON credit_notes
FOR EACH ROW EXECUTE FUNCTION assert_sale_invoice_company();

CREATE OR REPLACE FUNCTION assert_entry_unit() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  parent_company uuid;
  product_company uuid;
  product_unit uuid;
  unit_company uuid;
  unit_base uuid;
  unit_factor numeric(14, 3);
BEGIN
  SELECT company_id, unit_id INTO product_company, product_unit FROM products WHERE id = NEW.product_id;
  SELECT company_id, base_unit_id, factor INTO unit_company, unit_base, unit_factor FROM units WHERE id = NEW.unit_id;

  IF TG_TABLE_NAME = 'opening_stock_lines' THEN
    SELECT company_id INTO parent_company FROM opening_stocks WHERE id = NEW.opening_stock_id;
  ELSIF TG_TABLE_NAME = 'purchase_lines' THEN
    SELECT company_id INTO parent_company FROM purchase_bills WHERE id = NEW.purchase_bill_id;
  ELSIF TG_TABLE_NAME = 'sale_lines' THEN
    SELECT company_id INTO parent_company FROM sale_invoices WHERE id = NEW.sale_invoice_id;
    IF NEW.lot_id IS NOT NULL THEN
      PERFORM 1 FROM stock_lots
      WHERE id = NEW.lot_id AND company_id = parent_company AND product_id = NEW.product_id;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'lot must belong to the sale company and product';
      END IF;
    END IF;
  END IF;

  IF parent_company IS DISTINCT FROM product_company OR parent_company IS DISTINCT FROM unit_company THEN
    RAISE EXCEPTION 'line product and unit must belong to the document company';
  END IF;
  IF unit_base IS NULL AND NEW.unit_id IS DISTINCT FROM product_unit THEN
    RAISE EXCEPTION 'unit does not belong to the product base unit';
  END IF;
  IF unit_base IS NOT NULL AND unit_base IS DISTINCT FROM product_unit THEN
    RAISE EXCEPTION 'unit does not belong to the product base unit';
  END IF;
  IF NEW.factor IS DISTINCT FROM unit_factor THEN
    RAISE EXCEPTION 'line factor must match the unit factor';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER opening_stock_lines_unit ON opening_stock_lines;
CREATE TRIGGER opening_stock_lines_unit
BEFORE INSERT OR UPDATE ON opening_stock_lines
FOR EACH ROW EXECUTE FUNCTION assert_entry_unit();

DROP TRIGGER purchase_lines_unit ON purchase_lines;
CREATE TRIGGER purchase_lines_unit
BEFORE INSERT OR UPDATE ON purchase_lines
FOR EACH ROW EXECUTE FUNCTION assert_entry_unit();

DROP TRIGGER sale_lines_unit ON sale_lines;
CREATE TRIGGER sale_lines_unit
BEFORE INSERT OR UPDATE ON sale_lines
FOR EACH ROW EXECUTE FUNCTION assert_entry_unit();

CREATE FUNCTION assert_stock_lot_company() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  source_company uuid;
  source_product uuid;
BEGIN
  PERFORM 1 FROM products WHERE id = NEW.product_id AND company_id = NEW.company_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'stock lot must belong to the product company';
  END IF;

  IF NEW.purchase_line_id IS NOT NULL THEN
    SELECT b.company_id, l.product_id INTO source_company, source_product
    FROM purchase_lines l
    JOIN purchase_bills b ON b.id = l.purchase_bill_id
    WHERE l.id = NEW.purchase_line_id;
  ELSE
    SELECT o.company_id, l.product_id INTO source_company, source_product
    FROM opening_stock_lines l
    JOIN opening_stocks o ON o.id = l.opening_stock_id
    WHERE l.id = NEW.opening_stock_line_id;
  END IF;

  IF source_company IS DISTINCT FROM NEW.company_id OR source_product IS DISTINCT FROM NEW.product_id THEN
    RAISE EXCEPTION 'stock lot must match its source line company and product';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER stock_lots_company
BEFORE INSERT OR UPDATE OF company_id, product_id, purchase_line_id, opening_stock_line_id ON stock_lots
FOR EACH ROW EXECUTE FUNCTION assert_stock_lot_company();

CREATE OR REPLACE FUNCTION prevent_stock_lot_change() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'stock lots cannot be deleted';
  END IF;

  IF NEW.id IS DISTINCT FROM OLD.id
    OR NEW.company_id IS DISTINCT FROM OLD.company_id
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

CREATE OR REPLACE FUNCTION assert_debit_line_unit() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  src_unit uuid;
  src_factor numeric(14, 3);
  src_bill uuid;
  note_bill uuid;
  note_company uuid;
  bill_company uuid;
BEGIN
  SELECT unit_id, factor, purchase_bill_id INTO src_unit, src_factor, src_bill
  FROM purchase_lines WHERE id = NEW.purchase_line_id;
  SELECT purchase_bill_id, company_id INTO note_bill, note_company
  FROM debit_notes WHERE id = NEW.debit_note_id;
  SELECT company_id INTO bill_company FROM purchase_bills WHERE id = src_bill;

  IF src_bill IS DISTINCT FROM note_bill OR bill_company IS DISTINCT FROM note_company THEN
    RAISE EXCEPTION 'debit note line must use a purchase line of the same bill';
  END IF;
  IF NEW.unit_id IS DISTINCT FROM src_unit OR NEW.factor IS DISTINCT FROM src_factor THEN
    RAISE EXCEPTION 'debit note line must keep the purchase line unit';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER debit_note_lines_unit ON debit_note_lines;
CREATE TRIGGER debit_note_lines_unit
BEFORE INSERT OR UPDATE ON debit_note_lines
FOR EACH ROW EXECUTE FUNCTION assert_debit_line_unit();

CREATE OR REPLACE FUNCTION assert_credit_line_unit() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  src_unit uuid;
  src_factor numeric(14, 3);
  src_invoice uuid;
  note_invoice uuid;
  note_company uuid;
  invoice_company uuid;
BEGIN
  SELECT unit_id, factor, sale_invoice_id INTO src_unit, src_factor, src_invoice
  FROM sale_lines WHERE id = NEW.sale_line_id;
  SELECT sale_invoice_id, company_id INTO note_invoice, note_company
  FROM credit_notes WHERE id = NEW.credit_note_id;
  SELECT company_id INTO invoice_company FROM sale_invoices WHERE id = src_invoice;

  IF src_invoice IS DISTINCT FROM note_invoice OR invoice_company IS DISTINCT FROM note_company THEN
    RAISE EXCEPTION 'credit note line must use a sale line of the same invoice';
  END IF;
  IF NEW.unit_id IS DISTINCT FROM src_unit OR NEW.factor IS DISTINCT FROM src_factor THEN
    RAISE EXCEPTION 'credit note line must keep the sale line unit';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER credit_note_lines_unit ON credit_note_lines;
CREATE TRIGGER credit_note_lines_unit
BEFORE INSERT OR UPDATE ON credit_note_lines
FOR EACH ROW EXECUTE FUNCTION assert_credit_line_unit();
