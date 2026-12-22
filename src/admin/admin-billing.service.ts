import { BadRequestException, ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import type { PoolClient } from "pg";
import { knownFields } from "../common/body";
import { assertGstinState, gstinValue } from "../common/gst";
import { likePattern } from "../common/query";
import { isUuid } from "../company/membership.service";
import { Database } from "../db/database";
import {
  assertSellerReady,
  billingFor,
  billingOf,
  finalizePaidOrder,
  insertOrder,
  orderSelect,
  planPrice,
  readOrder,
  readSettings,
  toOrder,
  type BillingStatus,
  type OrderRow,
} from "../billing/billing-store";
import { taxWithin } from "../billing/pricing";
import { offerSelect, type OfferRow } from "../billing/quote";

const settingsFields = [
  "trialEnabled",
  "trialDays",
  "gracePeriodDays",
  "sacCode",
  "sellerLegalName",
  "sellerGstin",
  "sellerStateCode",
  "sellerStateName",
  "sellerAddress",
];
const offerFields = [
  "kind",
  "name",
  "code",
  "description",
  "discountType",
  "discountPercent",
  "discountAmountPaise",
  "maxDiscountPaise",
  "planId",
  "startsAt",
  "endsAt",
  "maxRedemptions",
  "maxPerCompany",
  "firstPurchaseOnly",
  "stackableWithSeasonal",
  "isActive",
];
const lockedOnceUsed = ["code", "discountType", "discountPercent", "discountAmountPaise"];
const activateFields = ["durationDays", "amountPaidPaise", "waivePayment", "manualReference", "note"];
const statusFilters = ["all", "trialing", "active", "expired", "none"];
const orderStatuses = ["created", "paid", "failed", "refunded", "cancelled"];
const paymentMethods = ["razorpay", "manual", "free_coupon"];

type Offer = {
  kind: "seasonal" | "coupon";
  name: string;
  code: string | null;
  description: string;
  discountType: "percent" | "flat";
  discountPercent: number | null;
  discountAmountPaise: number | null;
  maxDiscountPaise: number | null;
  planId: string | null;
  startsAt: string | null;
  endsAt: string | null;
  maxRedemptions: number | null;
  maxPerCompany: number;
  firstPurchaseOnly: boolean;
  stackableWithSeasonal: boolean;
  isActive: boolean;
};

const newOffer: Omit<Offer, "kind" | "name" | "discountType"> = {
  code: null,
  description: "",
  discountPercent: null,
  discountAmountPaise: null,
  maxDiscountPaise: null,
  planId: null,
  startsAt: null,
  endsAt: null,
  maxRedemptions: null,
  maxPerCompany: 1,
  firstPurchaseOnly: false,
  stackableWithSeasonal: false,
  isActive: true,
};

@Injectable()
export class AdminBillingService {
  constructor(private readonly database: Database) {}

  async settings() {
    const pool = this.database.pool;
    const [settings, price] = await Promise.all([readSettings(pool), planPrice(pool, null)]);
    return { ...settings, defaultPlan: price };
  }

  async updateSettings(adminId: string, body: unknown) {
    const input = knownFields(objectBody(body), settingsFields);
    if (Object.keys(input).length === 0) throw new BadRequestException("No fields to update");
    await this.inTransaction(async (client) => {
      const current = await readSettings(client, true);
      const next = { ...current };
      if ("trialEnabled" in input) next.trialEnabled = bool(input.trialEnabled, "trialEnabled");
      if ("trialDays" in input) next.trialDays = int(input.trialDays, "trialDays", 1, 365);
      if ("gracePeriodDays" in input) next.gracePeriodDays = int(input.gracePeriodDays, "gracePeriodDays", 0, 90);
      if ("sacCode" in input) {
        if (typeof input.sacCode !== "string" || !/^[0-9]{6}$/.test(input.sacCode.trim())) throw new BadRequestException("sacCode must be 6 digits");
        next.sacCode = input.sacCode.trim();
      }
      if ("sellerLegalName" in input) next.sellerLegalName = requiredText(input.sellerLegalName, "sellerLegalName");
      if ("sellerStateCode" in input) {
        if (typeof input.sellerStateCode !== "string" || !/^[0-9]{2}$/.test(input.sellerStateCode)) {
          throw new BadRequestException("sellerStateCode must be a 2-digit GST state code");
        }
        next.sellerStateCode = input.sellerStateCode;
      }
      if ("sellerStateName" in input) next.sellerStateName = requiredText(input.sellerStateName, "sellerStateName");
      if ("sellerAddress" in input) next.sellerAddress = text(input.sellerAddress, "sellerAddress");
      if ("sellerGstin" in input) next.sellerGstin = input.sellerGstin === "" ? "" : gstinValue(input.sellerGstin);
      assertGstinState(next.sellerGstin || null, next.sellerStateCode);
      await client.query(
        `UPDATE billing_settings SET
           trial_enabled = $1, trial_days = $2, grace_period_days = $3, sac_code = $4, seller_legal_name = $5,
           seller_gstin = $6, seller_state_code = $7, seller_state_name = $8, seller_address = $9,
           updated_by = $10, updated_at = now()
         WHERE id = 1`,
        [
          next.trialEnabled,
          next.trialDays,
          next.gracePeriodDays,
          next.sacCode,
          next.sellerLegalName,
          next.sellerGstin,
          next.sellerStateCode,
          next.sellerStateName,
          next.sellerAddress,
          adminId,
        ],
      );
    });
    return this.settings();
  }

  async offers() {
    const result = await this.database.pool.query<OfferRow>(`${offerSelect("NULL")} ORDER BY o.created_at DESC, o.id`);
    return result.rows.map(toOffer);
  }

  async createOffer(adminId: string, body: unknown) {
    const input = knownFields(objectBody(body), offerFields);
    for (const field of ["kind", "name", "discountType"]) {
      if (!(field in input)) throw new BadRequestException(`${field} is required`);
    }
    const offer = validOffer({ ...newOffer, ...(input as Partial<Offer>) } as Offer);
    const id = await this.saveOffer(async (values) => {
      const result = await this.database.pool.query<{ id: string }>(
        `INSERT INTO billing_offers (
           kind, name, code, description, discount_type, discount_percent, discount_amount_paise, max_discount_paise, plan_id,
           starts_at, ends_at, max_redemptions, max_per_company, first_purchase_only, stackable_with_seasonal, is_active, created_by
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17)
         RETURNING id`,
        [...values, adminId],
      );
      return result.rows[0].id;
    }, offer);
    return this.offer(id);
  }

  async updateOffer(offerId: string, body: unknown) {
    const input = knownFields(objectBody(body), offerFields);
    if (Object.keys(input).length === 0) throw new BadRequestException("No fields to update");
    const current = await this.offerRow(offerId);
    const existing = toOffer(current);
    if ("kind" in input && input.kind !== existing.kind) throw new BadRequestException("kind cannot change; create a new offer instead");
    if (current.used > 0) {
      const sent = (field: string) => (field === "code" && typeof input.code === "string" ? input.code.trim().toUpperCase() : input[field]);
      const changed = lockedOnceUsed.filter((field) => field in input && sent(field) !== existing[field as keyof typeof existing]);
      if (changed.length > 0) {
        throw new BadRequestException(
          `This offer has been redeemed, so ${changed.join(", ")} cannot change. Deactivate it and create a new offer instead.`,
        );
      }
    }
    const merged = { ...existing, ...(input as Partial<Offer>) } as Offer;
    if (input.discountType === "flat") {
      merged.discountPercent = null;
      merged.maxDiscountPaise = null;
    } else if (input.discountType === "percent") {
      merged.discountAmountPaise = null;
    }
    const offer = validOffer(merged);
    await this.saveOffer(async (values) => {
      await this.database.pool.query(
        `UPDATE billing_offers SET
           kind = $1, name = $2, code = $3, description = $4, discount_type = $5, discount_percent = $6,
           discount_amount_paise = $7, max_discount_paise = $8, plan_id = $9, starts_at = $10, ends_at = $11,
           max_redemptions = $12, max_per_company = $13, first_purchase_only = $14, stackable_with_seasonal = $15,
           is_active = $16, updated_at = now()
         WHERE id = $17`,
        [...values, offerId],
      );
      return offerId;
    }, offer);
    return this.offer(offerId);
  }

  async companies(query: Record<string, unknown>) {
    const q = typeof query.q === "string" ? query.q.trim() : "";
    const status = typeof query.status === "string" && query.status !== "" ? query.status : "all";
    if (!statusFilters.includes(status)) throw new BadRequestException(`status must be one of ${statusFilters.join(", ")}`);
    const limit = pageSize(query.limit);
    const offset = pageOffset(query.offset);
    const result = await this.database.pool.query<{
      id: string;
      legal_name: string;
      gstin: string;
      state_code: string;
      owner_id: string | null;
      owner_email: string | null;
      owner_name: string | null;
      paid_orders: number;
    }>(
      `SELECT c.id, c.legal_name, c.gstin, c.state_code,
         u.id AS owner_id, u.email AS owner_email, u.full_name AS owner_name,
         (SELECT count(*) FROM billing_orders b WHERE b.company_id = c.id AND b.status = 'paid')::int AS paid_orders
       FROM company c
       LEFT JOIN LATERAL (
         SELECT user_id FROM company_members WHERE company_id = c.id AND role = 'owner' ORDER BY created_at LIMIT 1
       ) owner ON true
       LEFT JOIN app_users u ON u.id = owner.user_id
       WHERE $1 = '' OR c.legal_name ILIKE $2 OR c.gstin ILIKE $2 OR u.email ILIKE $2
       ORDER BY c.legal_name, c.id`,
      [q, likePattern(q)],
    );
    const billing = await billingOf(this.database.pool, result.rows.map((row) => row.id));
    const items = result.rows
      .map((row) => ({
        id: row.id,
        legalName: row.legal_name,
        gstin: row.gstin.trim(),
        stateCode: row.state_code.trim(),
        owner: row.owner_id ? { id: row.owner_id, email: row.owner_email ?? "", fullName: row.owner_name ?? "" } : null,
        paidOrders: row.paid_orders,
        billing: billing.get(row.id)!,
      }))
      .filter((item) => status === "all" || item.billing.status === (status as BillingStatus));
    return { items: items.slice(offset, offset + limit), total: items.length, limit, offset };
  }

  async activate(adminId: string, companyId: string, body: unknown) {
    assertCompanyId(companyId);
    const input = knownFields(objectBody(body), activateFields);
    const waive = "waivePayment" in input ? bool(input.waivePayment, "waivePayment") : false;
    const amount = "amountPaidPaise" in input ? int(input.amountPaidPaise, "amountPaidPaise", 1, 100_000_000) : null;
    if (waive && amount !== null) throw new BadRequestException("Send amountPaidPaise or waivePayment, not both");
    if (!waive && amount === null) throw new BadRequestException("amountPaidPaise is required unless waivePayment is true");
    const durationDays = "durationDays" in input ? int(input.durationDays, "durationDays", 1, 3660) : null;
    const manualReference = "manualReference" in input ? text(input.manualReference, "manualReference") : "";
    const note = "note" in input ? text(input.note, "note") : "";

    const orderId = await this.inTransaction(async (client) => {
      const company = await client.query<{ state_code: string }>("SELECT state_code FROM company WHERE id = $1 FOR UPDATE", [companyId]);
      if (!company.rows[0]) throw new NotFoundException("Company not found");
      const settings = await readSettings(client);
      const price = await planPrice(client, null);
      if (amount !== null) assertSellerReady(settings);
      const supplyType = company.rows[0].state_code.trim() === settings.sellerStateCode.trim() ? "intra" : "inter";
      const tax = taxWithin(amount ?? 0, price.taxPercent, supplyType);
      const id = await insertOrder(
        client,
        {
          companyId,
          userId: adminId,
          price,
          status: "created",
          paymentMethod: "manual",
          baseAmountPaise: tax.taxableAmountPaise,
          seasonalOfferId: null,
          seasonalOfferName: null,
          seasonalDiscountPaise: 0,
          couponOfferId: null,
          couponCode: null,
          couponDiscountPaise: 0,
          supplyType,
          tax,
          durationDays,
          manualReference,
          note: waive ? (note ? `Complimentary. ${note}` : "Complimentary") : note,
        },
        settings,
      );
      await finalizePaidOrder(client, id);
      return id;
    });
    return { order: (await readOrder(this.database.pool, orderId))!, billing: await billingFor(this.database.pool, companyId) };
  }

  async cancel(companyId: string, body: unknown) {
    assertCompanyId(companyId);
    const input = knownFields(body === undefined || body === null ? {} : objectBody(body), ["note"]);
    const note = "note" in input ? text(input.note, "note") : "";
    const cancelled = await this.inTransaction(async (client) => {
      const company = await client.query("SELECT id FROM company WHERE id = $1 FOR UPDATE", [companyId]);
      if (company.rowCount === 0) throw new NotFoundException("Company not found");
      const result = await client.query(
        `UPDATE company_subscriptions
         SET status = 'cancelled', cancelled_at = now(),
             note = CASE WHEN $2 = '' THEN note WHEN note = '' THEN $2 ELSE note || E'\\n' || $2 END
         WHERE company_id = $1 AND status <> 'cancelled' AND ends_at > now()`,
        [companyId, note],
      );
      return result.rowCount ?? 0;
    });
    return { cancelled, billing: await billingFor(this.database.pool, companyId) };
  }

  async orders(query: Record<string, unknown>) {
    const where: string[] = [];
    const values: unknown[] = [];
    const filter = (value: unknown, allowed: string[], field: string, column: string) => {
      if (value === undefined || value === "") return;
      if (typeof value !== "string" || !allowed.includes(value)) throw new BadRequestException(`${field} must be one of ${allowed.join(", ")}`);
      values.push(value);
      where.push(`${column} = $${values.length}`);
    };
    filter(query.status, orderStatuses, "status", "o.status");
    filter(query.paymentMethod, paymentMethods, "paymentMethod", "o.payment_method");
    if (query.companyId !== undefined && query.companyId !== "") {
      if (typeof query.companyId !== "string" || !isUuid(query.companyId)) throw new BadRequestException("companyId must be a company id");
      values.push(query.companyId);
      where.push(`o.company_id = $${values.length}`);
    }
    if (typeof query.q === "string" && query.q.trim() !== "") {
      values.push(likePattern(query.q.trim()));
      const at = `$${values.length}`;
      where.push(`(o.invoice_no ILIKE ${at} OR o.buyer_legal_name ILIKE ${at} OR o.buyer_gstin ILIKE ${at} OR o.razorpay_order_id ILIKE ${at} OR o.razorpay_payment_id ILIKE ${at} OR o.manual_reference ILIKE ${at})`);
    }
    const limit = pageSize(query.limit);
    const offset = pageOffset(query.offset);
    const clause = where.length ? `WHERE ${where.join(" AND ")}` : "";
    const [rows, count] = await Promise.all([
      this.database.pool.query<OrderRow>(`${orderSelect} ${clause} ORDER BY o.created_at DESC, o.id LIMIT ${limit} OFFSET ${offset}`, values),
      this.database.pool.query<{ total: number }>(`SELECT count(*)::int AS total FROM billing_orders o ${clause}`, values),
    ]);
    return { items: rows.rows.map(toOrder), total: count.rows[0].total, limit, offset };
  }

  private async offer(offerId: string) {
    return toOffer(await this.offerRow(offerId));
  }

  private async offerRow(offerId: string): Promise<OfferRow> {
    if (!isUuid(offerId)) throw new BadRequestException("Invalid offer id");
    const result = await this.database.pool.query<OfferRow>(`${offerSelect("NULL")} WHERE o.id = $1`, [offerId]);
    if (!result.rows[0]) throw new NotFoundException("Offer not found");
    return result.rows[0];
  }

  private async saveOffer(write: (values: unknown[]) => Promise<string>, offer: Offer): Promise<string> {
    try {
      return await write([
        offer.kind,
        offer.name,
        offer.code,
        offer.description,
        offer.discountType,
        offer.discountPercent,
        offer.discountAmountPaise,
        offer.maxDiscountPaise,
        offer.planId,
        offer.startsAt,
        offer.endsAt,
        offer.maxRedemptions,
        offer.maxPerCompany,
        offer.firstPurchaseOnly,
        offer.stackableWithSeasonal,
        offer.isActive,
      ]);
    } catch (error) {
      const pg = error as { code?: string; constraint?: string };
      if (pg.code === "23505" && pg.constraint === "billing_offers_code_uq") throw new ConflictException("A coupon with this code already exists");
      if (pg.code === "23503") throw new BadRequestException("Unknown plan");
      throw error;
    }
  }

  private async inTransaction<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.database.pool.connect();
    try {
      await client.query("BEGIN");
      const result = await work(client);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }
}

function validOffer(offer: Offer): Offer {
  if (offer.kind !== "seasonal" && offer.kind !== "coupon") throw new BadRequestException("kind must be seasonal or coupon");
  const name = requiredText(offer.name, "name");
  let code: string | null = null;
  if (offer.kind === "coupon") {
    if (typeof offer.code !== "string" || !/^[A-Z0-9_-]{3,32}$/.test(offer.code.trim().toUpperCase())) {
      throw new BadRequestException("code must be 3 to 32 letters, digits, hyphens or underscores");
    }
    code = offer.code.trim().toUpperCase();
  } else if (offer.code !== null && offer.code !== "") {
    throw new BadRequestException("A seasonal offer applies by itself and has no code");
  }
  if (offer.discountType !== "percent" && offer.discountType !== "flat") throw new BadRequestException("discountType must be percent or flat");
  let discountPercent: number | null = null;
  let discountAmountPaise: number | null = null;
  let maxDiscountPaise: number | null = null;
  if (offer.discountType === "percent") {
    const value = offer.discountPercent;
    if (typeof value !== "number" || !(value > 0 && value <= 100) || Math.round(value * 100) !== value * 100) {
      throw new BadRequestException("discountPercent must be more than 0 and at most 100, with up to 2 decimals");
    }
    if (offer.discountAmountPaise !== null) throw new BadRequestException("A percent offer has no discountAmountPaise");
    discountPercent = value;
    maxDiscountPaise = offer.maxDiscountPaise === null ? null : int(offer.maxDiscountPaise, "maxDiscountPaise", 1, 100_000_000);
  } else {
    if (offer.discountPercent !== null || offer.maxDiscountPaise !== null) {
      throw new BadRequestException("A flat offer has no discountPercent or maxDiscountPaise");
    }
    discountAmountPaise = int(offer.discountAmountPaise, "discountAmountPaise", 1, 100_000_000);
  }
  if (offer.planId !== null && (typeof offer.planId !== "string" || !isUuid(offer.planId))) throw new BadRequestException("planId must be a plan id");
  const startsAt = timestamp(offer.startsAt, "startsAt");
  const endsAt = timestamp(offer.endsAt, "endsAt");
  if (startsAt && endsAt && endsAt <= startsAt) throw new BadRequestException("endsAt must be after startsAt");
  return {
    kind: offer.kind,
    name,
    code,
    description: text(offer.description, "description"),
    discountType: offer.discountType,
    discountPercent,
    discountAmountPaise,
    maxDiscountPaise,
    planId: offer.planId,
    startsAt,
    endsAt,
    maxRedemptions: offer.maxRedemptions === null ? null : int(offer.maxRedemptions, "maxRedemptions", 1, 10_000_000),
    maxPerCompany: int(offer.maxPerCompany, "maxPerCompany", 1, 1000),
    firstPurchaseOnly: bool(offer.firstPurchaseOnly, "firstPurchaseOnly"),
    stackableWithSeasonal: bool(offer.stackableWithSeasonal, "stackableWithSeasonal"),
    isActive: bool(offer.isActive, "isActive"),
  };
}

function toOffer(row: OfferRow) {
  const now = Date.now();
  const exhausted = row.max_redemptions !== null && row.used >= row.max_redemptions;
  const lifecycleStatus = !row.is_active
    ? "disabled"
    : row.ends_at && row.ends_at.getTime() <= now
      ? "expired"
      : exhausted
        ? "exhausted"
        : row.starts_at && row.starts_at.getTime() > now
          ? "scheduled"
          : "active";
  return {
    id: row.id,
    kind: row.kind,
    name: row.name,
    code: row.code,
    description: row.description,
    discountType: row.discount_type,
    discountPercent: row.discount_percent === null ? null : Number(row.discount_percent),
    discountAmountPaise: row.discount_amount_paise,
    maxDiscountPaise: row.max_discount_paise,
    planId: row.plan_id,
    startsAt: row.starts_at?.toISOString() ?? null,
    endsAt: row.ends_at?.toISOString() ?? null,
    maxRedemptions: row.max_redemptions,
    maxPerCompany: row.max_per_company,
    firstPurchaseOnly: row.first_purchase_only,
    stackableWithSeasonal: row.stackable_with_seasonal,
    isActive: row.is_active,
    redemptionCount: row.used,
    lifecycleStatus,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

function assertCompanyId(companyId: string): void {
  if (!isUuid(companyId)) throw new BadRequestException("Invalid company id");
}

function objectBody(body: unknown): Record<string, unknown> {
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new BadRequestException("Expected an object");
  return body as Record<string, unknown>;
}

function requiredText(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim() === "") throw new BadRequestException(`${field} is required`);
  return value.trim();
}

function text(value: unknown, field: string): string {
  if (typeof value !== "string") throw new BadRequestException(`${field} must be a string`);
  return value.trim();
}

function bool(value: unknown, field: string): boolean {
  if (typeof value !== "boolean") throw new BadRequestException(`${field} must be a boolean`);
  return value;
}

function int(value: unknown, field: string, min: number, max: number): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) {
    throw new BadRequestException(`${field} must be an integer from ${min} to ${max}`);
  }
  return value;
}

function timestamp(value: unknown, field: string): string | null {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value !== "string" || Number.isNaN(Date.parse(value)) || !/^\d{4}-\d{2}-\d{2}T/.test(value)) {
    throw new BadRequestException(`${field} must be a date and time like 2026-10-20T00:00:00+05:30`);
  }
  return new Date(value).toISOString();
}

function pageSize(value: unknown): number {
  if (value === undefined || value === "") return 50;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 100) throw new BadRequestException("limit must be an integer from 1 to 100");
  return parsed;
}

function pageOffset(value: unknown): number {
  if (value === undefined || value === "") return 0;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 0) throw new BadRequestException("offset must be an integer of 0 or more");
  return parsed;
}
