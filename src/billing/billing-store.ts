import { BadRequestException } from "@nestjs/common";
import type { Pool, PoolClient } from "pg";
import { shopToday } from "../common/dates";
import { docNumber, financialYear } from "../common/series";

export type Queryable = Pool | PoolClient;

export type BillingStatus = "trialing" | "active" | "expired" | "none";

export type CompanyBilling = {
  status: BillingStatus;
  planCode: string | null;
  planName: string | null;
  startsAt: string | null;
  endsAt: string | null;
  daysRemaining: number;
  inGracePeriod: boolean;
  readOnly: boolean;
};

export type BillingSettings = {
  trialEnabled: boolean;
  trialDays: number;
  gracePeriodDays: number;
  sacCode: string;
  sellerLegalName: string;
  sellerGstin: string;
  sellerStateCode: string;
  sellerStateName: string;
  sellerAddress: string;
  updatedAt: string;
};

export type PlanPrice = {
  planId: string;
  planCode: string;
  planName: string;
  planDescription: string;
  priceId: string;
  amountPaise: number;
  intervalUnit: "day" | "month" | "year";
  intervalCount: number;
  taxPercent: number;
};

export type BillingOrder = {
  id: string;
  companyId: string;
  status: "created" | "paid" | "failed" | "refunded" | "cancelled";
  paymentMethod: "razorpay" | "manual" | "free_coupon";
  planId: string;
  planCode: string;
  planName: string;
  currency: "INR";
  baseAmountPaise: number;
  seasonalOfferId: string | null;
  seasonalOfferName: string | null;
  seasonalDiscountPaise: number;
  couponOfferId: string | null;
  couponCode: string | null;
  couponDiscountPaise: number;
  taxableAmountPaise: number;
  taxPercent: number;
  supplyType: "intra" | "inter";
  cgstPaise: number;
  sgstPaise: number;
  igstPaise: number;
  totalAmountPaise: number;
  durationDays: number | null;
  invoiceNo: string | null;
  invoiceDate: string | null;
  periodStartsAt: string | null;
  periodEndsAt: string | null;
  buyer: { legalName: string; gstin: string; stateCode: string; stateName: string; address: string };
  seller: { legalName: string; gstin: string; stateCode: string; stateName: string; address: string };
  sacCode: string;
  razorpayOrderId: string | null;
  razorpayPaymentId: string | null;
  manualReference: string;
  note: string;
  paidAt: string | null;
  createdAt: string;
};

const DAY_MS = 86_400_000;

export const orderSelect = `
  SELECT o.*, p.code AS plan_code, p.name AS plan_name
  FROM billing_orders o
  JOIN billing_plans p ON p.id = o.plan_id`;

export async function billingOf(db: Queryable, companyIds: string[]): Promise<Map<string, CompanyBilling>> {
  const result = new Map<string, CompanyBilling>();
  if (companyIds.length === 0) return result;
  const rows = await db.query<{ company_id: string; status: string; starts_at: Date; ends_at: Date; code: string; name: string }>(
    `SELECT s.company_id, s.status, s.starts_at, s.ends_at, p.code, p.name
     FROM company_subscriptions s
     JOIN billing_plans p ON p.id = s.plan_id
     WHERE s.company_id = ANY($1::uuid[]) AND s.status <> 'cancelled'
     ORDER BY s.ends_at`,
    [companyIds],
  );
  const settings = await db.query<{ grace_period_days: number }>("SELECT grace_period_days FROM billing_settings WHERE id = 1");
  const graceMs = (settings.rows[0]?.grace_period_days ?? 0) * DAY_MS;
  const now = Date.now();
  const byCompany = new Map<string, typeof rows.rows>();
  for (const row of rows.rows) byCompany.set(row.company_id, [...(byCompany.get(row.company_id) ?? []), row]);

  for (const companyId of companyIds) {
    const periods = byCompany.get(companyId) ?? [];
    const last = periods.at(-1);
    if (!last) {
      result.set(companyId, { status: "none", planCode: null, planName: null, startsAt: null, endsAt: null, daysRemaining: 0, inGracePeriod: false, readOnly: true });
      continue;
    }
    const endsAt = last.ends_at.getTime();
    const plan = { planCode: last.code, planName: last.name, endsAt: last.ends_at.toISOString() };
    if (endsAt > now) {
      const live = periods.filter((period) => period.ends_at.getTime() > now);
      const current = live.find((period) => period.starts_at.getTime() <= now) ?? live[0];
      result.set(companyId, {
        status: live.some((period) => period.status === "active") ? "active" : "trialing",
        ...plan,
        startsAt: current.starts_at.toISOString(),
        daysRemaining: Math.max(1, Math.ceil((endsAt - now) / DAY_MS)),
        inGracePeriod: false,
        readOnly: false,
      });
      continue;
    }
    const inGracePeriod = endsAt + graceMs > now;
    result.set(companyId, { status: "expired", ...plan, startsAt: null, daysRemaining: 0, inGracePeriod, readOnly: !inGracePeriod });
  }
  return result;
}

export async function billingFor(db: Queryable, companyId: string): Promise<CompanyBilling> {
  return (await billingOf(db, [companyId])).get(companyId)!;
}

export async function readSettings(db: Queryable, lock = false): Promise<BillingSettings> {
  const result = await db.query<{
    trial_enabled: boolean;
    trial_days: number;
    grace_period_days: number;
    sac_code: string;
    seller_legal_name: string;
    seller_gstin: string;
    seller_state_code: string;
    seller_state_name: string;
    seller_address: string;
    updated_at: Date;
  }>(`SELECT * FROM billing_settings WHERE id = 1${lock ? " FOR UPDATE" : ""}`);
  const row = result.rows[0];
  return {
    trialEnabled: row.trial_enabled,
    trialDays: row.trial_days,
    gracePeriodDays: row.grace_period_days,
    sacCode: row.sac_code,
    sellerLegalName: row.seller_legal_name,
    sellerGstin: row.seller_gstin,
    sellerStateCode: row.seller_state_code,
    sellerStateName: row.seller_state_name,
    sellerAddress: row.seller_address,
    updatedAt: row.updated_at.toISOString(),
  };
}

export function sellerReady(settings: BillingSettings): boolean {
  return settings.sellerGstin !== "" && settings.sellerAddress.trim() !== "";
}

export function assertSellerReady(settings: BillingSettings): void {
  if (!sellerReady(settings)) {
    throw new BadRequestException("Paid subscriptions are not available yet: the platform's seller GSTIN and address are not set");
  }
}

// The plan's price in force now; planId null means the default plan.
export async function planPrice(db: Queryable, planId: string | null): Promise<PlanPrice> {
  const result = await db.query<{
    plan_id: string;
    code: string;
    name: string;
    description: string;
    price_id: string;
    amount_paise: number;
    interval_unit: "day" | "month" | "year";
    interval_count: number;
    tax_percent: string;
  }>(
    `SELECT p.id AS plan_id, p.code, p.name, p.description,
       pr.id AS price_id, pr.amount_paise, pr.interval_unit, pr.interval_count, pr.tax_percent
     FROM billing_plans p
     JOIN LATERAL (
       SELECT * FROM billing_plan_prices
       WHERE plan_id = p.id AND is_active AND effective_from <= now()
       ORDER BY effective_from DESC
       LIMIT 1
     ) pr ON true
     WHERE p.is_active AND CASE WHEN $1::uuid IS NULL THEN p.is_default ELSE p.id = $1::uuid END`,
    [planId],
  );
  const row = result.rows[0];
  if (!row) throw new BadRequestException(planId ? "Unknown or inactive plan" : "No subscription plan is available");
  return {
    planId: row.plan_id,
    planCode: row.code,
    planName: row.name,
    planDescription: row.description,
    priceId: row.price_id,
    amountPaise: row.amount_paise,
    intervalUnit: row.interval_unit,
    intervalCount: row.interval_count,
    taxPercent: Number(row.tax_percent),
  };
}

// Inside the company-create transaction. The first company a user creates while trials are on gets the trial.
export async function startTrial(client: PoolClient, userId: string, companyId: string): Promise<void> {
  const settings = await readSettings(client);
  if (!settings.trialEnabled) return;
  const claim = await client.query(
    `INSERT INTO user_trial_claims (user_id, company_id, trial_days) VALUES ($1, $2, $3)
     ON CONFLICT (user_id) DO NOTHING
     RETURNING user_id`,
    [userId, companyId, settings.trialDays],
  );
  if (claim.rowCount === 0) return;
  const price = await planPrice(client, null);
  await client.query(
    `INSERT INTO company_subscriptions (company_id, plan_id, plan_price_id, status, source, starts_at, ends_at)
     VALUES ($1, $2, $3, 'trialing', 'trial', now(), now() + make_interval(days => $4))`,
    [companyId, price.planId, price.priceId, settings.trialDays],
  );
}

// Marks an order paid and adds its access period after any time the company already has. Safe to call again:
// a second call for a paid order changes nothing, so checkout verify and the webhook can race.
export async function finalizePaidOrder(
  client: PoolClient,
  orderId: string,
  payment: { paymentId: string; signature: string | null } | null = null,
): Promise<boolean> {
  const locked = await client.query<{
    id: string;
    company_id: string;
    user_id: string;
    status: string;
    payment_method: "razorpay" | "manual" | "free_coupon";
    plan_id: string;
    plan_price_id: string;
    total_amount_paise: number;
    duration_days: number | null;
    seasonal_offer_id: string | null;
    seasonal_discount_paise: number;
    coupon_offer_id: string | null;
    coupon_discount_paise: number;
    interval_unit: string;
    interval_count: number;
  }>(
    `SELECT o.*, pr.interval_unit, pr.interval_count
     FROM billing_orders o
     JOIN billing_plan_prices pr ON pr.id = o.plan_price_id
     WHERE o.id = $1
     FOR UPDATE OF o`,
    [orderId],
  );
  const order = locked.rows[0];
  if (!order || (order.status !== "created" && order.status !== "failed")) return false;

  await client.query("SELECT id FROM company WHERE id = $1 FOR UPDATE", [order.company_id]);
  const period = await client.query<{ starts_at: Date; ends_at: Date }>(
    `WITH base AS (
       SELECT GREATEST(now(), COALESCE(
         (SELECT max(ends_at) FROM company_subscriptions WHERE company_id = $1 AND status <> 'cancelled'),
         now())) AS starts_at
     )
     SELECT starts_at, starts_at + CASE
       WHEN $2::int IS NOT NULL THEN make_interval(days => $2::int)
       WHEN $3 = 'year' THEN make_interval(years => $4)
       WHEN $3 = 'month' THEN make_interval(months => $4)
       ELSE make_interval(days => $4)
     END AS ends_at
     FROM base`,
    [order.company_id, order.duration_days, order.interval_unit, order.interval_count],
  );
  const { starts_at: startsAt, ends_at: endsAt } = period.rows[0];

  let invoiceNo: string | null = null;
  const invoiceDate = shopToday();
  if (order.total_amount_paise > 0) {
    const fy = financialYear(invoiceDate);
    const series = await client.query<{ prefix: string; number: number }>(
      `INSERT INTO billing_invoice_series (fy, next_number) VALUES ($1, 2)
       ON CONFLICT (fy) DO UPDATE SET next_number = billing_invoice_series.next_number + 1
       RETURNING prefix, next_number - 1 AS number`,
      [fy],
    );
    invoiceNo = docNumber(series.rows[0].prefix, fy, series.rows[0].number);
  }

  await client.query(
    `UPDATE billing_orders SET
       status = 'paid', paid_at = now(), invoice_no = $2, invoice_date = $3,
       period_starts_at = $4, period_ends_at = $5,
       razorpay_payment_id = COALESCE($6, razorpay_payment_id),
       razorpay_signature = COALESCE($7, razorpay_signature),
       updated_at = now()
     WHERE id = $1`,
    [order.id, invoiceNo, invoiceNo ? invoiceDate : null, startsAt, endsAt, payment?.paymentId ?? null, payment?.signature ?? null],
  );
  for (const [offerId, discount] of [
    [order.seasonal_offer_id, order.seasonal_discount_paise],
    [order.coupon_offer_id, order.coupon_discount_paise],
  ] as const) {
    if (!offerId) continue;
    await client.query(
      `INSERT INTO billing_offer_redemptions (offer_id, order_id, company_id, user_id, discount_paise)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (offer_id, order_id) DO NOTHING`,
      [offerId, order.id, order.company_id, order.user_id, discount],
    );
  }
  const source = order.payment_method === "manual" ? "manual_admin" : order.payment_method;
  await client.query(
    `INSERT INTO company_subscriptions (company_id, plan_id, plan_price_id, order_id, status, source, starts_at, ends_at, granted_by)
     VALUES ($1, $2, $3, $4, 'active', $5, $6, $7, $8)`,
    [order.company_id, order.plan_id, order.plan_price_id, order.id, source, startsAt, endsAt, source === "manual_admin" ? order.user_id : null],
  );
  return true;
}

export async function readOrder(db: Queryable, orderId: string, companyId: string | null = null): Promise<BillingOrder | null> {
  const result = await db.query<OrderRow>(
    `${orderSelect} WHERE o.id = $1 AND ($2::uuid IS NULL OR o.company_id = $2::uuid)`,
    [orderId, companyId],
  );
  return result.rows[0] ? toOrder(result.rows[0]) : null;
}

export type OrderRow = {
  id: string;
  company_id: string;
  status: BillingOrder["status"];
  payment_method: BillingOrder["paymentMethod"];
  plan_id: string;
  plan_code: string;
  plan_name: string;
  base_amount_paise: number;
  seasonal_offer_id: string | null;
  seasonal_offer_name: string | null;
  seasonal_discount_paise: number;
  coupon_offer_id: string | null;
  coupon_code: string | null;
  coupon_discount_paise: number;
  taxable_amount_paise: number;
  tax_percent: string;
  supply_type: "intra" | "inter";
  cgst_paise: number;
  sgst_paise: number;
  igst_paise: number;
  total_amount_paise: number;
  duration_days: number | null;
  invoice_no: string | null;
  invoice_date: Date | string | null;
  period_starts_at: Date | null;
  period_ends_at: Date | null;
  buyer_legal_name: string;
  buyer_gstin: string;
  buyer_state_code: string;
  buyer_state_name: string;
  buyer_address: string;
  seller_legal_name: string;
  seller_gstin: string;
  seller_state_code: string;
  seller_state_name: string;
  seller_address: string;
  sac_code: string;
  razorpay_order_id: string | null;
  razorpay_payment_id: string | null;
  manual_reference: string;
  note: string;
  paid_at: Date | null;
  created_at: Date;
};

export function toOrder(row: OrderRow): BillingOrder {
  return {
    id: row.id,
    companyId: row.company_id,
    status: row.status,
    paymentMethod: row.payment_method,
    planId: row.plan_id,
    planCode: row.plan_code,
    planName: row.plan_name,
    currency: "INR",
    baseAmountPaise: row.base_amount_paise,
    seasonalOfferId: row.seasonal_offer_id,
    seasonalOfferName: row.seasonal_offer_name,
    seasonalDiscountPaise: row.seasonal_discount_paise,
    couponOfferId: row.coupon_offer_id,
    couponCode: row.coupon_code,
    couponDiscountPaise: row.coupon_discount_paise,
    taxableAmountPaise: row.taxable_amount_paise,
    taxPercent: Number(row.tax_percent),
    supplyType: row.supply_type,
    cgstPaise: row.cgst_paise,
    sgstPaise: row.sgst_paise,
    igstPaise: row.igst_paise,
    totalAmountPaise: row.total_amount_paise,
    durationDays: row.duration_days,
    invoiceNo: row.invoice_no,
    invoiceDate: row.invoice_date === null ? null : dayOf(row.invoice_date),
    periodStartsAt: row.period_starts_at?.toISOString() ?? null,
    periodEndsAt: row.period_ends_at?.toISOString() ?? null,
    buyer: {
      legalName: row.buyer_legal_name,
      gstin: row.buyer_gstin,
      stateCode: row.buyer_state_code.trim(),
      stateName: row.buyer_state_name,
      address: row.buyer_address,
    },
    seller: {
      legalName: row.seller_legal_name,
      gstin: row.seller_gstin,
      stateCode: row.seller_state_code.trim(),
      stateName: row.seller_state_name,
      address: row.seller_address,
    },
    sacCode: row.sac_code,
    razorpayOrderId: row.razorpay_order_id,
    razorpayPaymentId: row.razorpay_payment_id,
    manualReference: row.manual_reference,
    note: row.note,
    paidAt: row.paid_at?.toISOString() ?? null,
    createdAt: row.created_at.toISOString(),
  };
}

function dayOf(value: Date | string): string {
  if (typeof value === "string") return value.slice(0, 10);
  return `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, "0")}-${String(value.getDate()).padStart(2, "0")}`;
}

export async function appendNote(client: Queryable, orderId: string, note: string): Promise<void> {
  await client.query(
    `UPDATE billing_orders SET note = CASE WHEN note = '' THEN $2 ELSE note || E'\\n' || $2 END, updated_at = now() WHERE id = $1`,
    [orderId, note],
  );
}

// Company GST details copied onto an order, so a later company edit does not change an issued invoice.
export async function buyerOf(client: Queryable, companyId: string): Promise<{ legal_name: string; gstin: string; state_code: string; state_name: string; address: string; phone: string } | null> {
  const result = await client.query<{ legal_name: string; gstin: string; state_code: string; state_name: string; address: string; phone: string }>(
    "SELECT legal_name, gstin, state_code, state_name, address, phone FROM company WHERE id = $1",
    [companyId],
  );
  return result.rows[0] ?? null;
}

export type OrderInsert = {
  companyId: string;
  userId: string;
  price: PlanPrice;
  status: "created";
  paymentMethod: BillingOrder["paymentMethod"];
  baseAmountPaise: number;
  seasonalOfferId: string | null;
  seasonalOfferName: string | null;
  seasonalDiscountPaise: number;
  couponOfferId: string | null;
  couponCode: string | null;
  couponDiscountPaise: number;
  supplyType: "intra" | "inter";
  tax: { taxableAmountPaise: number; cgstPaise: number; sgstPaise: number; igstPaise: number; totalAmountPaise: number };
  durationDays: number | null;
  manualReference: string;
  note: string;
};

export async function insertOrder(client: PoolClient, input: OrderInsert, settings: BillingSettings): Promise<string> {
  const buyer = await buyerOf(client, input.companyId);
  if (!buyer) throw new BadRequestException("Company not found");
  const result = await client.query<{ id: string }>(
    `INSERT INTO billing_orders (
       company_id, user_id, plan_id, plan_price_id, status, payment_method,
       base_amount_paise, seasonal_offer_id, seasonal_offer_name, seasonal_discount_paise,
       coupon_offer_id, coupon_code, coupon_discount_paise,
       taxable_amount_paise, tax_percent, supply_type, cgst_paise, sgst_paise, igst_paise, total_amount_paise,
       duration_days, buyer_legal_name, buyer_gstin, buyer_state_code, buyer_state_name, buyer_address,
       seller_legal_name, seller_gstin, seller_state_code, seller_state_name, seller_address, sac_code,
       manual_reference, note
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20,
       $21, $22, $23, $24, $25, $26, $27, $28, $29, $30, $31, $32, $33, $34)
     RETURNING id`,
    [
      input.companyId,
      input.userId,
      input.price.planId,
      input.price.priceId,
      input.status,
      input.paymentMethod,
      input.baseAmountPaise,
      input.seasonalOfferId,
      input.seasonalOfferName,
      input.seasonalDiscountPaise,
      input.couponOfferId,
      input.couponCode,
      input.couponDiscountPaise,
      input.tax.taxableAmountPaise,
      input.price.taxPercent,
      input.supplyType,
      input.tax.cgstPaise,
      input.tax.sgstPaise,
      input.tax.igstPaise,
      input.tax.totalAmountPaise,
      input.durationDays,
      buyer.legal_name,
      buyer.gstin.trim(),
      buyer.state_code,
      buyer.state_name,
      buyer.address,
      settings.sellerLegalName,
      settings.sellerGstin,
      settings.sellerStateCode,
      settings.sellerStateName,
      settings.sellerAddress,
      settings.sacCode,
      input.manualReference,
      input.note,
    ],
  );
  return result.rows[0].id;
}
