-- v1.4: per-business annual subscription, configurable trial, offers, Razorpay orders, platform GST invoices.

CREATE TABLE billing_settings (
  id smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  trial_enabled boolean NOT NULL DEFAULT true,
  trial_days integer NOT NULL DEFAULT 14 CHECK (trial_days BETWEEN 1 AND 365),
  grace_period_days integer NOT NULL DEFAULT 0 CHECK (grace_period_days BETWEEN 0 AND 90),
  sac_code text NOT NULL DEFAULT '998314' CHECK (sac_code ~ '^[0-9]{6}$'),
  seller_legal_name text NOT NULL DEFAULT 'Mahiruho Consulting Services Pvt. Ltd.',
  seller_gstin text NOT NULL DEFAULT '',
  seller_state_code char(2) NOT NULL DEFAULT '19' CHECK (seller_state_code ~ '^[0-9]{2}$'),
  seller_state_name text NOT NULL DEFAULT 'West Bengal',
  seller_address text NOT NULL DEFAULT '',
  updated_by uuid REFERENCES app_users (id),
  updated_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO billing_settings (id) VALUES (1);

CREATE TABLE billing_plans (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code text NOT NULL UNIQUE CHECK (code ~ '^[a-z0-9_-]{2,48}$'),
  name text NOT NULL,
  description text NOT NULL DEFAULT '',
  features jsonb NOT NULL DEFAULT '{}'::jsonb,
  is_active boolean NOT NULL DEFAULT true,
  is_default boolean NOT NULL DEFAULT false,
  sort_order integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX billing_plans_one_default_uq ON billing_plans ((true)) WHERE is_default;

-- A price never changes: a new price is a new row, and the old one is deactivated.
CREATE TABLE billing_plan_prices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  plan_id uuid NOT NULL REFERENCES billing_plans (id),
  currency char(3) NOT NULL DEFAULT 'INR' CHECK (currency = 'INR'),
  amount_paise integer NOT NULL CHECK (amount_paise >= 0),
  interval_unit text NOT NULL CHECK (interval_unit IN ('day', 'month', 'year')),
  interval_count integer NOT NULL DEFAULT 1 CHECK (interval_count >= 1),
  tax_percent numeric(4, 2) NOT NULL DEFAULT 18.00 CHECK (tax_percent >= 0 AND tax_percent <= 28),
  is_active boolean NOT NULL DEFAULT true,
  effective_from timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX billing_plan_prices_plan_active_idx ON billing_plan_prices (plan_id, is_active, effective_from DESC);

WITH plan AS (
  INSERT INTO billing_plans (code, name, description, is_active, is_default, sort_order)
  VALUES ('annual_standard', 'mRetail Annual', 'Full access for 1 business for 1 year', true, true, 1)
  RETURNING id
)
INSERT INTO billing_plan_prices (plan_id, amount_paise, interval_unit, interval_count, tax_percent, effective_from)
SELECT id, 1200000, 'year', 1, 18.00, '2026-01-01T00:00:00+05:30' FROM plan;

CREATE TABLE billing_offers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind text NOT NULL CHECK (kind IN ('seasonal', 'coupon')),
  name text NOT NULL CHECK (btrim(name) <> ''),
  code text,
  description text NOT NULL DEFAULT '',
  discount_type text NOT NULL CHECK (discount_type IN ('percent', 'flat')),
  discount_percent numeric(5, 2) CHECK (discount_percent IS NULL OR (discount_percent > 0 AND discount_percent <= 100)),
  discount_amount_paise integer CHECK (discount_amount_paise IS NULL OR discount_amount_paise > 0),
  max_discount_paise integer CHECK (max_discount_paise IS NULL OR max_discount_paise > 0),
  plan_id uuid REFERENCES billing_plans (id),
  starts_at timestamptz,
  ends_at timestamptz,
  max_redemptions integer CHECK (max_redemptions IS NULL OR max_redemptions >= 1),
  max_per_company integer NOT NULL DEFAULT 1 CHECK (max_per_company >= 1),
  first_purchase_only boolean NOT NULL DEFAULT false,
  stackable_with_seasonal boolean NOT NULL DEFAULT false,
  is_active boolean NOT NULL DEFAULT true,
  created_by uuid REFERENCES app_users (id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (
    (kind = 'seasonal' AND code IS NULL)
    OR (kind = 'coupon' AND code IS NOT NULL AND code ~ '^[A-Z0-9_-]{3,32}$')
  ),
  CHECK (
    (discount_type = 'percent' AND discount_percent IS NOT NULL AND discount_amount_paise IS NULL)
    OR (discount_type = 'flat' AND discount_amount_paise IS NOT NULL AND discount_percent IS NULL AND max_discount_paise IS NULL)
  ),
  CHECK (starts_at IS NULL OR ends_at IS NULL OR ends_at > starts_at)
);

CREATE UNIQUE INDEX billing_offers_code_uq ON billing_offers (code) WHERE code IS NOT NULL;
CREATE INDEX billing_offers_kind_active_idx ON billing_offers (kind, is_active);

-- One free trial per user, on the first company they create while trials are on.
CREATE TABLE user_trial_claims (
  user_id uuid PRIMARY KEY REFERENCES app_users (id),
  company_id uuid NOT NULL REFERENCES company (id),
  trial_days integer NOT NULL CHECK (trial_days >= 1),
  claimed_at timestamptz NOT NULL DEFAULT now()
);

-- Platform invoice numbers, MRB/2026-27/0001: one series per financial year across all companies.
CREATE TABLE billing_invoice_series (
  fy text PRIMARY KEY CHECK (fy ~ '^[0-9]{4}-[0-9]{2}$'),
  prefix text NOT NULL DEFAULT 'MRB',
  next_number integer NOT NULL DEFAULT 1 CHECK (next_number >= 1)
);

-- user_id is who created the order: the owner at checkout, or the platform admin for a manual activation.
CREATE TABLE billing_orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES company (id),
  user_id uuid NOT NULL REFERENCES app_users (id),
  plan_id uuid NOT NULL REFERENCES billing_plans (id),
  plan_price_id uuid NOT NULL REFERENCES billing_plan_prices (id),
  status text NOT NULL CHECK (status IN ('created', 'paid', 'failed', 'refunded', 'cancelled')),
  payment_method text NOT NULL CHECK (payment_method IN ('razorpay', 'manual', 'free_coupon')),
  currency char(3) NOT NULL DEFAULT 'INR' CHECK (currency = 'INR'),
  base_amount_paise integer NOT NULL CHECK (base_amount_paise >= 0),
  seasonal_offer_id uuid REFERENCES billing_offers (id),
  seasonal_offer_name text,
  seasonal_discount_paise integer NOT NULL DEFAULT 0 CHECK (seasonal_discount_paise >= 0),
  coupon_offer_id uuid REFERENCES billing_offers (id),
  coupon_code text,
  coupon_discount_paise integer NOT NULL DEFAULT 0 CHECK (coupon_discount_paise >= 0),
  taxable_amount_paise integer NOT NULL CHECK (taxable_amount_paise >= 0),
  tax_percent numeric(4, 2) NOT NULL,
  supply_type text NOT NULL CHECK (supply_type IN ('intra', 'inter')),
  cgst_paise integer NOT NULL DEFAULT 0 CHECK (cgst_paise >= 0),
  sgst_paise integer NOT NULL DEFAULT 0 CHECK (sgst_paise >= 0),
  igst_paise integer NOT NULL DEFAULT 0 CHECK (igst_paise >= 0),
  total_amount_paise integer NOT NULL CHECK (total_amount_paise >= 0),
  duration_days integer CHECK (duration_days IS NULL OR duration_days BETWEEN 1 AND 3660),
  invoice_no text UNIQUE,
  invoice_date date,
  period_starts_at timestamptz,
  period_ends_at timestamptz,
  buyer_legal_name text NOT NULL,
  buyer_gstin text NOT NULL DEFAULT '',
  buyer_state_code char(2) NOT NULL,
  buyer_state_name text NOT NULL DEFAULT '',
  buyer_address text NOT NULL DEFAULT '',
  seller_legal_name text NOT NULL DEFAULT '',
  seller_gstin text NOT NULL DEFAULT '',
  seller_state_code char(2) NOT NULL,
  seller_state_name text NOT NULL DEFAULT '',
  seller_address text NOT NULL DEFAULT '',
  sac_code text NOT NULL,
  razorpay_order_id text UNIQUE,
  razorpay_payment_id text UNIQUE,
  razorpay_signature text,
  manual_reference text NOT NULL DEFAULT '',
  note text NOT NULL DEFAULT '',
  paid_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (taxable_amount_paise + cgst_paise + sgst_paise + igst_paise = total_amount_paise),
  CHECK (invoice_no IS NULL OR (status IN ('paid', 'refunded') AND total_amount_paise > 0 AND invoice_date IS NOT NULL)),
  CHECK (status NOT IN ('paid', 'refunded') OR (paid_at IS NOT NULL AND period_starts_at IS NOT NULL AND period_ends_at > period_starts_at))
);

CREATE INDEX billing_orders_company_created_idx ON billing_orders (company_id, created_at DESC);
CREATE INDEX billing_orders_status_created_idx ON billing_orders (status, created_at DESC);

-- Access periods. A company's access runs to the latest ends_at of its rows that are not cancelled.
CREATE TABLE company_subscriptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES company (id),
  plan_id uuid NOT NULL REFERENCES billing_plans (id),
  plan_price_id uuid REFERENCES billing_plan_prices (id),
  order_id uuid UNIQUE REFERENCES billing_orders (id),
  status text NOT NULL CHECK (status IN ('trialing', 'active', 'cancelled')),
  source text NOT NULL CHECK (source IN ('trial', 'razorpay', 'manual_admin', 'free_coupon', 'migration_trial')),
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL CHECK (ends_at > starts_at),
  cancelled_at timestamptz,
  granted_by uuid REFERENCES app_users (id),
  note text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((status = 'cancelled') = (cancelled_at IS NOT NULL))
);

CREATE INDEX company_subscriptions_company_ends_idx ON company_subscriptions (company_id, ends_at DESC);

CREATE TABLE billing_offer_redemptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  offer_id uuid NOT NULL REFERENCES billing_offers (id),
  order_id uuid NOT NULL REFERENCES billing_orders (id),
  company_id uuid NOT NULL REFERENCES company (id),
  user_id uuid NOT NULL REFERENCES app_users (id),
  discount_paise integer NOT NULL CHECK (discount_paise >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (offer_id, order_id)
);

CREATE INDEX billing_offer_redemptions_offer_company_idx ON billing_offer_redemptions (offer_id, company_id);

CREATE TABLE billing_webhook_events (
  event_id text PRIMARY KEY,
  event_type text NOT NULL,
  payload jsonb NOT NULL,
  processed_at timestamptz NOT NULL DEFAULT now()
);

-- Existing companies get 14 days from rollout. No trial claim is recorded, so the owner's next new company still gets one.
INSERT INTO company_subscriptions (company_id, plan_id, plan_price_id, status, source, starts_at, ends_at, note)
SELECT c.id, p.id, pr.id, 'trialing', 'migration_trial', now(), now() + interval '14 days', 'Rollout trial'
FROM company c
CROSS JOIN (SELECT id FROM billing_plans WHERE is_default) p
CROSS JOIN LATERAL (
  SELECT id FROM billing_plan_prices WHERE plan_id = p.id AND is_active ORDER BY effective_from DESC LIMIT 1
) pr;
