ALTER TABLE products
  ADD COLUMN service_price numeric(14, 2)
    CHECK (service_price IS NULL OR service_price >= 0),
  ADD CONSTRAINT products_service_price_type_chk
    CHECK (type = 'service' OR service_price IS NULL);

ALTER TABLE opening_stock_lines
  ADD COLUMN mrp numeric(14, 2)
    CHECK (mrp IS NULL OR mrp >= 0);

ALTER TABLE purchase_bills
  ADD COLUMN discount_amount numeric(14, 2) NOT NULL DEFAULT 0
    CHECK (discount_amount >= 0);

ALTER TABLE purchase_lines
  ADD COLUMN mrp numeric(14, 2)
    CHECK (mrp IS NULL OR mrp >= 0),
  ADD COLUMN bill_discount_share numeric(14, 2) NOT NULL DEFAULT 0
    CHECK (bill_discount_share >= 0);

-- Per product base unit, so a pack MRP divided by its factor still multiplies back to the printed MRP.
ALTER TABLE stock_lots
  ADD COLUMN mrp numeric(14, 4)
    CHECK (mrp IS NULL OR mrp >= 0);

ALTER TABLE sale_invoices
  ADD COLUMN discount_amount numeric(14, 2) NOT NULL DEFAULT 0
    CHECK (discount_amount >= 0);

ALTER TABLE sale_lines
  ADD COLUMN bill_discount_share numeric(14, 2) NOT NULL DEFAULT 0
    CHECK (bill_discount_share >= 0);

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
    OR NEW.mrp IS DISTINCT FROM OLD.mrp
    OR NEW.hsn IS DISTINCT FROM OLD.hsn
    OR NEW.gst_percent IS DISTINCT FROM OLD.gst_percent
    OR NEW.created_at IS DISTINCT FROM OLD.created_at
  THEN
    RAISE EXCEPTION 'only qty_on_hand may change on a stock lot';
  END IF;

  RETURN NEW;
END;
$$;
