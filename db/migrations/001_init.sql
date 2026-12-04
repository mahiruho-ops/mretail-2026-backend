CREATE DOMAIN gst_percent AS numeric(4, 2)
  CHECK (VALUE IN (0, 5, 12, 18, 28));

CREATE DOMAIN doc_status AS text
  CHECK (VALUE IN ('draft', 'posted'));

CREATE TABLE app_users (
  id uuid PRIMARY KEY,
  email text NOT NULL DEFAULT '',
  full_name text NOT NULL DEFAULT '',
  first_seen_at timestamptz NOT NULL,
  last_seen_at timestamptz NOT NULL
);

CREATE TABLE company (
  id smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  legal_name text NOT NULL,
  address text NOT NULL DEFAULT '',
  state_code char(2) NOT NULL CHECK (state_code ~ '^[0-9]{2}$'),
  state_name text NOT NULL,
  gstin varchar(15) NOT NULL CHECK (gstin ~ '^[0-9]{2}[0-9A-Za-z]{13}$'),
  phone text NOT NULL DEFAULT '',
  retail_tax_mode text NOT NULL DEFAULT 'inclusive' CHECK (retail_tax_mode IN ('inclusive', 'exclusive')),
  wholesale_tax_mode text NOT NULL DEFAULT 'exclusive' CHECK (wholesale_tax_mode IN ('inclusive', 'exclusive')),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE units (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL UNIQUE,
  code text NOT NULL UNIQUE,
  base_unit_id uuid REFERENCES units (id),
  factor numeric(14, 3) NOT NULL,
  is_active boolean NOT NULL DEFAULT true,
  CHECK (
    (base_unit_id IS NULL AND factor = 1)
    OR (base_unit_id IS NOT NULL AND factor > 0)
  )
);

CREATE INDEX units_base_unit_idx ON units (base_unit_id);

CREATE TABLE products (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  type text NOT NULL CHECK (type IN ('physical', 'service')),
  name text NOT NULL,
  sku text NOT NULL UNIQUE,
  unit_id uuid NOT NULL REFERENCES units (id),
  hsn text NOT NULL DEFAULT '',
  gst_percent gst_percent NOT NULL,
  track_batch boolean NOT NULL DEFAULT false,
  track_expiry boolean NOT NULL DEFAULT false,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (type <> 'service' OR (track_batch = false AND track_expiry = false))
);

CREATE TABLE customers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  phone text NOT NULL DEFAULT '',
  address text NOT NULL DEFAULT '',
  state_code char(2) CHECK (state_code IS NULL OR state_code ~ '^[0-9]{2}$'),
  state_name text,
  gstin varchar(15) CHECK (gstin IS NULL OR gstin ~ '^[0-9]{2}[0-9A-Za-z]{13}$'),
  is_cash boolean NOT NULL DEFAULT false,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX customers_gstin_uq ON customers (gstin) WHERE gstin IS NOT NULL;
CREATE UNIQUE INDEX customers_one_cash_uq ON customers ((true)) WHERE is_cash;

CREATE TABLE suppliers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  phone text NOT NULL DEFAULT '',
  address text NOT NULL DEFAULT '',
  state_code char(2) CHECK (state_code IS NULL OR state_code ~ '^[0-9]{2}$'),
  state_name text,
  gstin varchar(15) CHECK (gstin IS NULL OR gstin ~ '^[0-9]{2}[0-9A-Za-z]{13}$'),
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX suppliers_gstin_uq ON suppliers (gstin) WHERE gstin IS NOT NULL;

CREATE TABLE document_series (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  doc_type text NOT NULL CHECK (doc_type IN (
    'opening_stock', 'purchase_bill', 'payment', 'debit_note',
    'sale_invoice', 'receipt', 'credit_note'
  )),
  fy text NOT NULL,
  prefix text NOT NULL,
  next_number integer NOT NULL DEFAULT 1 CHECK (next_number >= 1),
  UNIQUE (doc_type, fy)
);

CREATE TABLE opening_stocks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  status doc_status NOT NULL DEFAULT 'draft',
  doc_no text,
  doc_date date NOT NULL,
  fy text,
  note text NOT NULL DEFAULT '',
  created_by uuid NOT NULL REFERENCES app_users (id),
  posted_by uuid REFERENCES app_users (id),
  posted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (
    status <> 'posted'
    OR (doc_no IS NOT NULL AND fy IS NOT NULL AND posted_by IS NOT NULL AND posted_at IS NOT NULL)
  )
);

CREATE UNIQUE INDEX opening_stocks_doc_no_uq ON opening_stocks (doc_no) WHERE doc_no IS NOT NULL;

CREATE TABLE opening_stock_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  opening_stock_id uuid NOT NULL REFERENCES opening_stocks (id) ON DELETE CASCADE,
  product_id uuid NOT NULL REFERENCES products (id),
  batch_no text,
  expiry_date date,
  unit_id uuid NOT NULL REFERENCES units (id),
  unit_name text NOT NULL,
  factor numeric(14, 3) NOT NULL CHECK (factor > 0),
  qty numeric(14, 3) NOT NULL CHECK (qty > 0),
  base_qty numeric(14, 3) NOT NULL CHECK (base_qty > 0),
  unit_cost numeric(14, 2) NOT NULL CHECK (unit_cost >= 0),
  hsn text NOT NULL,
  gst_percent gst_percent NOT NULL,
  sort_order integer NOT NULL,
  CHECK (base_qty = round(qty * factor, 3))
);

CREATE INDEX opening_stock_lines_doc_idx ON opening_stock_lines (opening_stock_id);

CREATE TABLE purchase_bills (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  supplier_id uuid NOT NULL REFERENCES suppliers (id),
  status doc_status NOT NULL DEFAULT 'draft',
  doc_no text,
  doc_date date NOT NULL,
  fy text,
  tax_mode text NOT NULL DEFAULT 'exclusive' CHECK (tax_mode IN ('inclusive', 'exclusive')),
  supply_type text CHECK (supply_type IS NULL OR supply_type IN ('intra', 'inter')),
  note text NOT NULL DEFAULT '',
  credit_to_apply numeric(14, 2) NOT NULL DEFAULT 0 CHECK (credit_to_apply >= 0),
  supplier_name text,
  supplier_gstin varchar(15) CHECK (supplier_gstin IS NULL OR supplier_gstin ~ '^[0-9]{2}[0-9A-Za-z]{13}$'),
  supplier_address text,
  supplier_state_code char(2) CHECK (supplier_state_code IS NULL OR supplier_state_code ~ '^[0-9]{2}$'),
  supplier_state_name text,
  company_legal_name text,
  company_address text,
  company_state_code char(2) CHECK (company_state_code IS NULL OR company_state_code ~ '^[0-9]{2}$'),
  company_gstin varchar(15) CHECK (company_gstin IS NULL OR company_gstin ~ '^[0-9]{2}[0-9A-Za-z]{13}$'),
  taxable_total numeric(14, 2) NOT NULL DEFAULT 0,
  cgst_total numeric(14, 2) NOT NULL DEFAULT 0,
  sgst_total numeric(14, 2) NOT NULL DEFAULT 0,
  igst_total numeric(14, 2) NOT NULL DEFAULT 0,
  round_off numeric(14, 2) NOT NULL DEFAULT 0,
  grand_total numeric(14, 2) NOT NULL DEFAULT 0,
  created_by uuid NOT NULL REFERENCES app_users (id),
  posted_by uuid REFERENCES app_users (id),
  posted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (
    status <> 'posted'
    OR (
      doc_no IS NOT NULL AND fy IS NOT NULL AND supply_type IS NOT NULL
      AND posted_by IS NOT NULL AND posted_at IS NOT NULL
      AND supplier_name IS NOT NULL AND supplier_address IS NOT NULL
      AND company_legal_name IS NOT NULL AND company_address IS NOT NULL
      AND company_state_code IS NOT NULL AND company_gstin IS NOT NULL
    )
  )
);

CREATE UNIQUE INDEX purchase_bills_doc_no_uq ON purchase_bills (doc_no) WHERE doc_no IS NOT NULL;

CREATE TABLE purchase_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  purchase_bill_id uuid NOT NULL REFERENCES purchase_bills (id) ON DELETE CASCADE,
  product_id uuid NOT NULL REFERENCES products (id),
  batch_no text,
  expiry_date date,
  unit_id uuid NOT NULL REFERENCES units (id),
  unit_name text NOT NULL,
  factor numeric(14, 3) NOT NULL CHECK (factor > 0),
  qty numeric(14, 3) NOT NULL CHECK (qty > 0),
  base_qty numeric(14, 3) NOT NULL CHECK (base_qty > 0),
  rate numeric(14, 2) NOT NULL CHECK (rate >= 0),
  discount_amount numeric(14, 2) NOT NULL DEFAULT 0 CHECK (discount_amount >= 0 AND discount_amount <= qty * rate),
  hsn text NOT NULL,
  gst_percent gst_percent NOT NULL,
  product_name text NOT NULL,
  sku text NOT NULL,
  taxable_value numeric(14, 2) NOT NULL DEFAULT 0,
  cgst_amount numeric(14, 2) NOT NULL DEFAULT 0,
  sgst_amount numeric(14, 2) NOT NULL DEFAULT 0,
  igst_amount numeric(14, 2) NOT NULL DEFAULT 0,
  line_total numeric(14, 2) NOT NULL DEFAULT 0,
  sort_order integer NOT NULL,
  CHECK (base_qty = round(qty * factor, 3))
);

CREATE INDEX purchase_lines_bill_idx ON purchase_lines (purchase_bill_id);

CREATE TABLE stock_lots (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id uuid NOT NULL REFERENCES products (id),
  purchase_line_id uuid UNIQUE REFERENCES purchase_lines (id),
  opening_stock_line_id uuid UNIQUE REFERENCES opening_stock_lines (id),
  batch_no text,
  expiry_date date,
  qty_on_hand numeric(14, 3) NOT NULL CHECK (qty_on_hand >= 0),
  unit_cost numeric(14, 2) NOT NULL CHECK (unit_cost >= 0),
  hsn text NOT NULL,
  gst_percent gst_percent NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (
    (purchase_line_id IS NOT NULL AND opening_stock_line_id IS NULL)
    OR (purchase_line_id IS NULL AND opening_stock_line_id IS NOT NULL)
  )
);

CREATE INDEX stock_lots_allocation_idx ON stock_lots (product_id, expiry_date, created_at);

CREATE TABLE payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  purchase_bill_id uuid NOT NULL REFERENCES purchase_bills (id) ON DELETE CASCADE,
  status doc_status NOT NULL DEFAULT 'draft',
  doc_no text,
  doc_date date NOT NULL,
  fy text,
  mode text NOT NULL CHECK (mode IN ('cash', 'upi', 'bank')),
  amount numeric(14, 2) NOT NULL CHECK (amount > 0),
  note text NOT NULL DEFAULT '',
  created_by uuid NOT NULL REFERENCES app_users (id),
  posted_by uuid REFERENCES app_users (id),
  posted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (
    status <> 'posted'
    OR (doc_no IS NOT NULL AND fy IS NOT NULL AND posted_by IS NOT NULL AND posted_at IS NOT NULL)
  )
);

CREATE UNIQUE INDEX payments_doc_no_uq ON payments (doc_no) WHERE doc_no IS NOT NULL;
CREATE INDEX payments_bill_idx ON payments (purchase_bill_id);

CREATE TABLE debit_notes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  purchase_bill_id uuid NOT NULL REFERENCES purchase_bills (id),
  supplier_id uuid NOT NULL REFERENCES suppliers (id),
  status doc_status NOT NULL DEFAULT 'draft',
  doc_no text,
  doc_date date NOT NULL,
  fy text,
  supply_type text CHECK (supply_type IS NULL OR supply_type IN ('intra', 'inter')),
  note text NOT NULL DEFAULT '',
  supplier_name text,
  supplier_gstin varchar(15) CHECK (supplier_gstin IS NULL OR supplier_gstin ~ '^[0-9]{2}[0-9A-Za-z]{13}$'),
  supplier_address text,
  supplier_state_code char(2) CHECK (supplier_state_code IS NULL OR supplier_state_code ~ '^[0-9]{2}$'),
  supplier_state_name text,
  company_legal_name text,
  company_address text,
  company_state_code char(2) CHECK (company_state_code IS NULL OR company_state_code ~ '^[0-9]{2}$'),
  company_gstin varchar(15) CHECK (company_gstin IS NULL OR company_gstin ~ '^[0-9]{2}[0-9A-Za-z]{13}$'),
  taxable_total numeric(14, 2) NOT NULL DEFAULT 0,
  cgst_total numeric(14, 2) NOT NULL DEFAULT 0,
  sgst_total numeric(14, 2) NOT NULL DEFAULT 0,
  igst_total numeric(14, 2) NOT NULL DEFAULT 0,
  round_off numeric(14, 2) NOT NULL DEFAULT 0,
  grand_total numeric(14, 2) NOT NULL DEFAULT 0,
  created_by uuid NOT NULL REFERENCES app_users (id),
  posted_by uuid REFERENCES app_users (id),
  posted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (
    status <> 'posted'
    OR (
      doc_no IS NOT NULL AND fy IS NOT NULL AND supply_type IS NOT NULL
      AND posted_by IS NOT NULL AND posted_at IS NOT NULL
      AND supplier_name IS NOT NULL AND supplier_address IS NOT NULL
      AND company_legal_name IS NOT NULL AND company_address IS NOT NULL
      AND company_state_code IS NOT NULL AND company_gstin IS NOT NULL
    )
  )
);

CREATE UNIQUE INDEX debit_notes_doc_no_uq ON debit_notes (doc_no) WHERE doc_no IS NOT NULL;
CREATE INDEX debit_notes_bill_idx ON debit_notes (purchase_bill_id);

CREATE TABLE debit_note_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  debit_note_id uuid NOT NULL REFERENCES debit_notes (id) ON DELETE CASCADE,
  purchase_line_id uuid NOT NULL REFERENCES purchase_lines (id),
  unit_id uuid NOT NULL REFERENCES units (id),
  unit_name text NOT NULL,
  factor numeric(14, 3) NOT NULL CHECK (factor > 0),
  qty numeric(14, 3) NOT NULL CHECK (qty >= 0),
  base_qty numeric(14, 3) NOT NULL CHECK (base_qty >= 0),
  rate numeric(14, 2) NOT NULL CHECK (rate >= 0),
  discount_amount numeric(14, 2) NOT NULL DEFAULT 0 CHECK (discount_amount >= 0 AND discount_amount <= qty * rate),
  hsn text NOT NULL,
  gst_percent gst_percent NOT NULL,
  product_name text NOT NULL,
  sku text NOT NULL,
  taxable_value numeric(14, 2) NOT NULL CHECK (taxable_value > 0),
  cgst_amount numeric(14, 2) NOT NULL DEFAULT 0,
  sgst_amount numeric(14, 2) NOT NULL DEFAULT 0,
  igst_amount numeric(14, 2) NOT NULL DEFAULT 0,
  line_total numeric(14, 2) NOT NULL DEFAULT 0,
  sort_order integer NOT NULL,
  CHECK (base_qty = round(qty * factor, 3))
);

CREATE INDEX debit_note_lines_note_idx ON debit_note_lines (debit_note_id);
CREATE INDEX debit_note_lines_purchase_line_idx ON debit_note_lines (purchase_line_id);

CREATE TABLE purchase_credit_applications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  purchase_bill_id uuid NOT NULL UNIQUE REFERENCES purchase_bills (id),
  amount numeric(14, 2) NOT NULL CHECK (amount > 0),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE sale_invoices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id uuid NOT NULL REFERENCES customers (id),
  status doc_status NOT NULL DEFAULT 'draft',
  doc_no text,
  doc_date date NOT NULL,
  fy text,
  sale_type text NOT NULL DEFAULT 'retail' CHECK (sale_type IN ('retail', 'wholesale')),
  tax_mode text NOT NULL DEFAULT 'inclusive' CHECK (tax_mode IN ('inclusive', 'exclusive')),
  supply_type text CHECK (supply_type IS NULL OR supply_type IN ('intra', 'inter')),
  note text NOT NULL DEFAULT '',
  credit_to_apply numeric(14, 2) NOT NULL DEFAULT 0 CHECK (credit_to_apply >= 0),
  customer_name text,
  customer_gstin varchar(15) CHECK (customer_gstin IS NULL OR customer_gstin ~ '^[0-9]{2}[0-9A-Za-z]{13}$'),
  customer_address text,
  customer_state_code char(2) CHECK (customer_state_code IS NULL OR customer_state_code ~ '^[0-9]{2}$'),
  customer_state_name text,
  company_legal_name text,
  company_address text,
  company_state_code char(2) CHECK (company_state_code IS NULL OR company_state_code ~ '^[0-9]{2}$'),
  company_gstin varchar(15) CHECK (company_gstin IS NULL OR company_gstin ~ '^[0-9]{2}[0-9A-Za-z]{13}$'),
  taxable_total numeric(14, 2) NOT NULL DEFAULT 0,
  cgst_total numeric(14, 2) NOT NULL DEFAULT 0,
  sgst_total numeric(14, 2) NOT NULL DEFAULT 0,
  igst_total numeric(14, 2) NOT NULL DEFAULT 0,
  round_off numeric(14, 2) NOT NULL DEFAULT 0,
  grand_total numeric(14, 2) NOT NULL DEFAULT 0,
  created_by uuid NOT NULL REFERENCES app_users (id),
  posted_by uuid REFERENCES app_users (id),
  posted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (
    status <> 'posted'
    OR (
      doc_no IS NOT NULL AND fy IS NOT NULL AND supply_type IS NOT NULL
      AND posted_by IS NOT NULL AND posted_at IS NOT NULL
      AND customer_name IS NOT NULL AND customer_address IS NOT NULL
      AND company_legal_name IS NOT NULL AND company_address IS NOT NULL
      AND company_state_code IS NOT NULL AND company_gstin IS NOT NULL
    )
  )
);

CREATE UNIQUE INDEX sale_invoices_doc_no_uq ON sale_invoices (doc_no) WHERE doc_no IS NOT NULL;

CREATE TABLE sale_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  sale_invoice_id uuid NOT NULL REFERENCES sale_invoices (id) ON DELETE CASCADE,
  product_id uuid NOT NULL REFERENCES products (id),
  lot_id uuid REFERENCES stock_lots (id),
  unit_id uuid NOT NULL REFERENCES units (id),
  unit_name text NOT NULL,
  factor numeric(14, 3) NOT NULL CHECK (factor > 0),
  qty numeric(14, 3) NOT NULL CHECK (qty > 0),
  base_qty numeric(14, 3) NOT NULL CHECK (base_qty > 0),
  rate numeric(14, 2) NOT NULL CHECK (rate >= 0),
  discount_amount numeric(14, 2) NOT NULL DEFAULT 0 CHECK (discount_amount >= 0 AND discount_amount <= qty * rate),
  hsn text NOT NULL,
  gst_percent gst_percent NOT NULL,
  product_name text NOT NULL,
  sku text NOT NULL,
  taxable_value numeric(14, 2) NOT NULL DEFAULT 0,
  cgst_amount numeric(14, 2) NOT NULL DEFAULT 0,
  sgst_amount numeric(14, 2) NOT NULL DEFAULT 0,
  igst_amount numeric(14, 2) NOT NULL DEFAULT 0,
  line_total numeric(14, 2) NOT NULL DEFAULT 0,
  sort_order integer NOT NULL,
  CHECK (base_qty = round(qty * factor, 3))
);

CREATE INDEX sale_lines_invoice_idx ON sale_lines (sale_invoice_id);
CREATE INDEX sale_lines_lot_idx ON sale_lines (lot_id);

CREATE TABLE receipts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  sale_invoice_id uuid NOT NULL REFERENCES sale_invoices (id) ON DELETE CASCADE,
  status doc_status NOT NULL DEFAULT 'draft',
  doc_no text,
  doc_date date NOT NULL,
  fy text,
  mode text NOT NULL CHECK (mode IN ('cash', 'upi', 'bank')),
  amount numeric(14, 2) NOT NULL CHECK (amount > 0),
  note text NOT NULL DEFAULT '',
  created_by uuid NOT NULL REFERENCES app_users (id),
  posted_by uuid REFERENCES app_users (id),
  posted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (
    status <> 'posted'
    OR (doc_no IS NOT NULL AND fy IS NOT NULL AND posted_by IS NOT NULL AND posted_at IS NOT NULL)
  )
);

CREATE UNIQUE INDEX receipts_doc_no_uq ON receipts (doc_no) WHERE doc_no IS NOT NULL;
CREATE INDEX receipts_invoice_idx ON receipts (sale_invoice_id);

CREATE TABLE credit_notes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  sale_invoice_id uuid NOT NULL REFERENCES sale_invoices (id),
  customer_id uuid NOT NULL REFERENCES customers (id),
  status doc_status NOT NULL DEFAULT 'draft',
  doc_no text,
  doc_date date NOT NULL,
  fy text,
  supply_type text CHECK (supply_type IS NULL OR supply_type IN ('intra', 'inter')),
  note text NOT NULL DEFAULT '',
  customer_name text,
  customer_gstin varchar(15) CHECK (customer_gstin IS NULL OR customer_gstin ~ '^[0-9]{2}[0-9A-Za-z]{13}$'),
  customer_address text,
  customer_state_code char(2) CHECK (customer_state_code IS NULL OR customer_state_code ~ '^[0-9]{2}$'),
  customer_state_name text,
  company_legal_name text,
  company_address text,
  company_state_code char(2) CHECK (company_state_code IS NULL OR company_state_code ~ '^[0-9]{2}$'),
  company_gstin varchar(15) CHECK (company_gstin IS NULL OR company_gstin ~ '^[0-9]{2}[0-9A-Za-z]{13}$'),
  taxable_total numeric(14, 2) NOT NULL DEFAULT 0,
  cgst_total numeric(14, 2) NOT NULL DEFAULT 0,
  sgst_total numeric(14, 2) NOT NULL DEFAULT 0,
  igst_total numeric(14, 2) NOT NULL DEFAULT 0,
  round_off numeric(14, 2) NOT NULL DEFAULT 0,
  grand_total numeric(14, 2) NOT NULL DEFAULT 0,
  created_by uuid NOT NULL REFERENCES app_users (id),
  posted_by uuid REFERENCES app_users (id),
  posted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (
    status <> 'posted'
    OR (
      doc_no IS NOT NULL AND fy IS NOT NULL AND supply_type IS NOT NULL
      AND posted_by IS NOT NULL AND posted_at IS NOT NULL
      AND customer_name IS NOT NULL AND customer_address IS NOT NULL
      AND company_legal_name IS NOT NULL AND company_address IS NOT NULL
      AND company_state_code IS NOT NULL AND company_gstin IS NOT NULL
    )
  )
);

CREATE UNIQUE INDEX credit_notes_doc_no_uq ON credit_notes (doc_no) WHERE doc_no IS NOT NULL;
CREATE INDEX credit_notes_invoice_idx ON credit_notes (sale_invoice_id);

CREATE TABLE credit_note_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  credit_note_id uuid NOT NULL REFERENCES credit_notes (id) ON DELETE CASCADE,
  sale_line_id uuid NOT NULL REFERENCES sale_lines (id),
  unit_id uuid NOT NULL REFERENCES units (id),
  unit_name text NOT NULL,
  factor numeric(14, 3) NOT NULL CHECK (factor > 0),
  qty numeric(14, 3) NOT NULL CHECK (qty >= 0),
  base_qty numeric(14, 3) NOT NULL CHECK (base_qty >= 0),
  rate numeric(14, 2) NOT NULL CHECK (rate >= 0),
  discount_amount numeric(14, 2) NOT NULL DEFAULT 0 CHECK (discount_amount >= 0 AND discount_amount <= qty * rate),
  hsn text NOT NULL,
  gst_percent gst_percent NOT NULL,
  product_name text NOT NULL,
  sku text NOT NULL,
  taxable_value numeric(14, 2) NOT NULL CHECK (taxable_value > 0),
  cgst_amount numeric(14, 2) NOT NULL DEFAULT 0,
  sgst_amount numeric(14, 2) NOT NULL DEFAULT 0,
  igst_amount numeric(14, 2) NOT NULL DEFAULT 0,
  line_total numeric(14, 2) NOT NULL DEFAULT 0,
  sort_order integer NOT NULL,
  CHECK (base_qty = round(qty * factor, 3))
);

CREATE INDEX credit_note_lines_note_idx ON credit_note_lines (credit_note_id);
CREATE INDEX credit_note_lines_sale_line_idx ON credit_note_lines (sale_line_id);

CREATE TABLE sale_credit_applications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  sale_invoice_id uuid NOT NULL UNIQUE REFERENCES sale_invoices (id),
  amount numeric(14, 2) NOT NULL CHECK (amount > 0),
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Placeholder company row. Real name, state, and GSTIN are saved from company settings.
INSERT INTO company (legal_name, state_code, state_name, gstin)
VALUES ('', '00', '', '00AAAAA0000A1Z0');

INSERT INTO units (name, code, factor)
VALUES
  ('piece', 'PCS', 1),
  ('kg', 'KG', 1),
  ('ltr', 'LTR', 1);

CREATE FUNCTION assert_unit_parent_is_base() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.base_unit_id IS NOT NULL AND EXISTS (
    SELECT 1 FROM products WHERE unit_id = NEW.id
  ) THEN
    RAISE EXCEPTION 'a product base unit cannot become a derived unit';
  END IF;

  IF NEW.base_unit_id IS NOT NULL AND EXISTS (
    SELECT 1 FROM units WHERE base_unit_id = NEW.id
  ) THEN
    RAISE EXCEPTION 'a base unit with derived units cannot itself be derived';
  END IF;

  IF NEW.base_unit_id IS NULL THEN
    RETURN NEW;
  END IF;

  PERFORM 1 FROM units WHERE id = NEW.base_unit_id AND base_unit_id IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'derived unit must reference a base unit';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER units_parent_is_base
BEFORE INSERT OR UPDATE OF base_unit_id ON units
FOR EACH ROW EXECUTE FUNCTION assert_unit_parent_is_base();

CREATE FUNCTION assert_product_base_unit() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  PERFORM 1 FROM units WHERE id = NEW.unit_id AND base_unit_id IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'product unit must be a base unit';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER products_base_unit
BEFORE INSERT OR UPDATE OF unit_id ON products
FOR EACH ROW EXECUTE FUNCTION assert_product_base_unit();

CREATE FUNCTION assert_entry_unit() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  product_unit uuid;
  unit_base uuid;
  unit_factor numeric(14, 3);
BEGIN
  SELECT unit_id INTO product_unit FROM products WHERE id = NEW.product_id;
  SELECT base_unit_id, factor INTO unit_base, unit_factor FROM units WHERE id = NEW.unit_id;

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

CREATE TRIGGER opening_stock_lines_unit
BEFORE INSERT OR UPDATE OF unit_id, factor, product_id ON opening_stock_lines
FOR EACH ROW EXECUTE FUNCTION assert_entry_unit();

CREATE TRIGGER purchase_lines_unit
BEFORE INSERT OR UPDATE OF unit_id, factor, product_id ON purchase_lines
FOR EACH ROW EXECUTE FUNCTION assert_entry_unit();

CREATE TRIGGER sale_lines_unit
BEFORE INSERT OR UPDATE OF unit_id, factor, product_id ON sale_lines
FOR EACH ROW EXECUTE FUNCTION assert_entry_unit();

CREATE FUNCTION assert_debit_line_unit() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  src_unit uuid;
  src_factor numeric(14, 3);
BEGIN
  SELECT unit_id, factor INTO src_unit, src_factor
  FROM purchase_lines WHERE id = NEW.purchase_line_id;
  IF NEW.unit_id IS DISTINCT FROM src_unit OR NEW.factor IS DISTINCT FROM src_factor THEN
    RAISE EXCEPTION 'debit note line must keep the purchase line unit';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER debit_note_lines_unit
BEFORE INSERT OR UPDATE OF unit_id, factor, purchase_line_id ON debit_note_lines
FOR EACH ROW EXECUTE FUNCTION assert_debit_line_unit();

CREATE FUNCTION assert_credit_line_unit() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  src_unit uuid;
  src_factor numeric(14, 3);
BEGIN
  SELECT unit_id, factor INTO src_unit, src_factor
  FROM sale_lines WHERE id = NEW.sale_line_id;
  IF NEW.unit_id IS DISTINCT FROM src_unit OR NEW.factor IS DISTINCT FROM src_factor THEN
    RAISE EXCEPTION 'credit note line must keep the sale line unit';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER credit_note_lines_unit
BEFORE INSERT OR UPDATE OF unit_id, factor, sale_line_id ON credit_note_lines
FOR EACH ROW EXECUTE FUNCTION assert_credit_line_unit();

INSERT INTO customers (name, is_cash)
VALUES ('Cash', true);
