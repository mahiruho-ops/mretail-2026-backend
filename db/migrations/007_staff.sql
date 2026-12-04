-- Shop staff: records, not logins. A sale invoice may name one staff member; the name is copied at post.
-- Staff are deactivated, never deleted, so posted invoices keep a valid link.

CREATE TABLE staff (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES company (id),
  name text NOT NULL CHECK (btrim(name) <> ''),
  phone text NOT NULL DEFAULT '',
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX staff_company_idx ON staff (company_id);
CREATE UNIQUE INDEX staff_company_active_name_uq ON staff (company_id, lower(name)) WHERE is_active;

ALTER TABLE sale_invoices ADD COLUMN staff_id uuid REFERENCES staff (id);
ALTER TABLE sale_invoices ADD COLUMN staff_name text;
ALTER TABLE sale_invoices ADD CONSTRAINT sale_invoices_staff_name_check
  CHECK (status <> 'posted' OR (staff_id IS NULL) = (staff_name IS NULL));

CREATE INDEX sale_invoices_staff_idx ON sale_invoices (staff_id) WHERE staff_id IS NOT NULL;

CREATE FUNCTION assert_staff_company() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.staff_id IS NULL THEN
    RETURN NEW;
  END IF;
  PERFORM 1 FROM staff WHERE id = NEW.staff_id AND company_id = NEW.company_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'staff must belong to this company';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER sale_invoices_staff_company
BEFORE INSERT OR UPDATE OF company_id, staff_id ON sale_invoices
FOR EACH ROW EXECUTE FUNCTION assert_staff_company();
