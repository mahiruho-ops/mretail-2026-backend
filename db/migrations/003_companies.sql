-- Many shops. Each Mahiruho user can own more than one. v1 writes role owner only.

DELETE FROM customers;
DELETE FROM units;
DROP TABLE company;

CREATE TABLE company (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  legal_name text NOT NULL,
  address text NOT NULL DEFAULT '',
  state_code char(2) NOT NULL CHECK (state_code ~ '^[0-9]{2}$'),
  state_name text NOT NULL,
  gstin varchar(15) NOT NULL UNIQUE CHECK (gstin ~ '^[0-9]{2}[0-9A-Za-z]{13}$'),
  phone text NOT NULL DEFAULT '',
  retail_tax_mode text NOT NULL DEFAULT 'inclusive' CHECK (retail_tax_mode IN ('inclusive', 'exclusive')),
  wholesale_tax_mode text NOT NULL DEFAULT 'exclusive' CHECK (wholesale_tax_mode IN ('inclusive', 'exclusive')),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE company_members (
  company_id uuid NOT NULL REFERENCES company (id),
  user_id uuid NOT NULL REFERENCES app_users (id),
  role text NOT NULL CHECK (role IN ('owner')),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, user_id)
);

CREATE INDEX company_members_user_idx ON company_members (user_id);

ALTER TABLE units ADD COLUMN company_id uuid NOT NULL REFERENCES company (id);
ALTER TABLE units DROP CONSTRAINT units_name_key;
ALTER TABLE units DROP CONSTRAINT units_code_key;
CREATE UNIQUE INDEX units_company_name_uq ON units (company_id, name);
CREATE UNIQUE INDEX units_company_code_uq ON units (company_id, code);

ALTER TABLE products ADD COLUMN company_id uuid NOT NULL REFERENCES company (id);
ALTER TABLE products DROP CONSTRAINT products_sku_key;
CREATE UNIQUE INDEX products_company_sku_uq ON products (company_id, sku);

ALTER TABLE customers ADD COLUMN company_id uuid NOT NULL REFERENCES company (id);
DROP INDEX customers_gstin_uq;
DROP INDEX customers_one_cash_uq;
CREATE UNIQUE INDEX customers_gstin_uq ON customers (company_id, gstin) WHERE gstin IS NOT NULL;
CREATE UNIQUE INDEX customers_one_cash_uq ON customers (company_id) WHERE is_cash;

ALTER TABLE suppliers ADD COLUMN company_id uuid NOT NULL REFERENCES company (id);
DROP INDEX suppliers_gstin_uq;
CREATE UNIQUE INDEX suppliers_gstin_uq ON suppliers (company_id, gstin) WHERE gstin IS NOT NULL;

ALTER TABLE document_series ADD COLUMN company_id uuid NOT NULL REFERENCES company (id);
ALTER TABLE document_series DROP CONSTRAINT document_series_doc_type_fy_key;
CREATE UNIQUE INDEX document_series_company_fy_uq ON document_series (company_id, doc_type, fy);

ALTER TABLE opening_stocks ADD COLUMN company_id uuid NOT NULL REFERENCES company (id);
DROP INDEX opening_stocks_doc_no_uq;
CREATE UNIQUE INDEX opening_stocks_doc_no_uq ON opening_stocks (company_id, doc_no) WHERE doc_no IS NOT NULL;

ALTER TABLE purchase_bills ADD COLUMN company_id uuid NOT NULL REFERENCES company (id);
DROP INDEX purchase_bills_doc_no_uq;
CREATE UNIQUE INDEX purchase_bills_doc_no_uq ON purchase_bills (company_id, doc_no) WHERE doc_no IS NOT NULL;

ALTER TABLE stock_lots ADD COLUMN company_id uuid NOT NULL REFERENCES company (id);
DROP INDEX stock_lots_allocation_idx;
CREATE INDEX stock_lots_allocation_idx ON stock_lots (company_id, product_id, expiry_date, created_at);

ALTER TABLE payments ADD COLUMN company_id uuid NOT NULL REFERENCES company (id);
DROP INDEX payments_doc_no_uq;
CREATE UNIQUE INDEX payments_doc_no_uq ON payments (company_id, doc_no) WHERE doc_no IS NOT NULL;

ALTER TABLE debit_notes ADD COLUMN company_id uuid NOT NULL REFERENCES company (id);
DROP INDEX debit_notes_doc_no_uq;
CREATE UNIQUE INDEX debit_notes_doc_no_uq ON debit_notes (company_id, doc_no) WHERE doc_no IS NOT NULL;

ALTER TABLE sale_invoices ADD COLUMN company_id uuid NOT NULL REFERENCES company (id);
DROP INDEX sale_invoices_doc_no_uq;
CREATE UNIQUE INDEX sale_invoices_doc_no_uq ON sale_invoices (company_id, doc_no) WHERE doc_no IS NOT NULL;

ALTER TABLE receipts ADD COLUMN company_id uuid NOT NULL REFERENCES company (id);
DROP INDEX receipts_doc_no_uq;
CREATE UNIQUE INDEX receipts_doc_no_uq ON receipts (company_id, doc_no) WHERE doc_no IS NOT NULL;

ALTER TABLE credit_notes ADD COLUMN company_id uuid NOT NULL REFERENCES company (id);
DROP INDEX credit_notes_doc_no_uq;
CREATE UNIQUE INDEX credit_notes_doc_no_uq ON credit_notes (company_id, doc_no) WHERE doc_no IS NOT NULL;

CREATE OR REPLACE FUNCTION assert_unit_parent_is_base() RETURNS trigger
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

  PERFORM 1 FROM units
  WHERE id = NEW.base_unit_id
    AND base_unit_id IS NULL
    AND company_id = NEW.company_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'derived unit must reference a base unit of the same company';
  END IF;

  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION assert_product_base_unit() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  PERFORM 1 FROM units
  WHERE id = NEW.unit_id
    AND base_unit_id IS NULL
    AND company_id = NEW.company_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'product unit must be a base unit of the same company';
  END IF;
  RETURN NEW;
END;
$$;
