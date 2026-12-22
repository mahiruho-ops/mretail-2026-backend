import { BadRequestException } from "@nestjs/common";
import { planPrice, readSettings, type BillingSettings, type PlanPrice, type Queryable } from "./billing-store";
import { discountPaise, rupees, taxOn, type Discount, type SupplyType, type TaxSplit } from "./pricing";

export type OfferRow = {
  id: string;
  kind: "seasonal" | "coupon";
  name: string;
  code: string | null;
  description: string;
  discount_type: "percent" | "flat";
  discount_percent: string | null;
  discount_amount_paise: number | null;
  max_discount_paise: number | null;
  plan_id: string | null;
  starts_at: Date | null;
  ends_at: Date | null;
  max_redemptions: number | null;
  max_per_company: number;
  first_purchase_only: boolean;
  stackable_with_seasonal: boolean;
  is_active: boolean;
  created_at: Date;
  updated_at: Date;
  used: number;
  used_here: number;
};

export type AppliedOffer = {
  id: string;
  kind: "seasonal" | "coupon";
  name: string;
  code: string | null;
  discountType: "percent" | "flat";
  discountPercent: number | null;
  discountAmountPaise: number | null;
  maxDiscountPaise: number | null;
};

export type Quote = {
  planId: string;
  planCode: string;
  planName: string;
  planPriceId: string;
  intervalUnit: PlanPrice["intervalUnit"];
  intervalCount: number;
  baseAmountPaise: number;
  seasonalOffer: AppliedOffer | null;
  seasonalDiscountPaise: number;
  couponOffer: AppliedOffer | null;
  couponDiscountPaise: number;
  taxPercent: number;
  supplyType: SupplyType;
  notice: string | null;
  amounts: Record<"base" | "seasonalDiscount" | "couponDiscount" | "taxable" | "cgst" | "sgst" | "igst" | "totalTax" | "total", number>;
} & TaxSplit;

export type QuoteContext = { quote: Quote; price: PlanPrice; settings: BillingSettings };

// Counts of redemptions for this offer overall and for this company, used for the caps.
export const offerSelect = (companyParam: string) => `
  SELECT o.*,
    (SELECT count(*) FROM billing_offer_redemptions r WHERE r.offer_id = o.id)::int AS used,
    (SELECT count(*) FROM billing_offer_redemptions r WHERE r.offer_id = o.id AND r.company_id = ${companyParam})::int AS used_here
  FROM billing_offers o`;

export async function buildQuote(db: Queryable, companyId: string, planId: string | null, couponCode: string | null): Promise<QuoteContext> {
  const price = await planPrice(db, planId);
  const settings = await readSettings(db);
  const company = await db.query<{ state_code: string }>("SELECT state_code FROM company WHERE id = $1", [companyId]);
  const purchased = await hasPurchased(db, companyId);
  const base = price.amountPaise;
  const now = Date.now();

  const seasonalRows = await db.query<OfferRow>(
    `${offerSelect("$1")}
     WHERE o.kind = 'seasonal' AND o.is_active
       AND (o.starts_at IS NULL OR o.starts_at <= now())
       AND (o.ends_at IS NULL OR o.ends_at > now())
       AND (o.plan_id IS NULL OR o.plan_id = $2)
     ORDER BY o.created_at, o.id`,
    [companyId, price.planId],
  );
  let seasonal: { offer: OfferRow; discount: number } | null = null;
  for (const offer of seasonalRows.rows) {
    if (capReason(offer, purchased)) continue;
    const discount = discountPaise(base, discountOf(offer));
    if (discount > 0 && (!seasonal || discount > seasonal.discount)) seasonal = { offer, discount };
  }

  let coupon: { offer: OfferRow; discount: number } | null = null;
  let notice: string | null = null;
  if (couponCode !== null) {
    const found = await db.query<OfferRow>(`${offerSelect("$1")} WHERE o.kind = 'coupon' AND o.code = $2`, [companyId, couponCode]);
    const offer = found.rows[0];
    const reason = !offer ? "Invalid coupon code" : couponReason(offer, price.planId, purchased, now);
    if (reason) throw new BadRequestException(reason);
    if (offer.stackable_with_seasonal) {
      coupon = { offer, discount: discountPaise(base - (seasonal?.discount ?? 0), discountOf(offer)) };
    } else {
      const discount = discountPaise(base, discountOf(offer));
      if (seasonal && seasonal.discount > discount) {
        notice = `Seasonal offer saves more (₹${money(seasonal.discount)}) than coupon ${offer.code} (₹${money(discount)}), so the seasonal discount is applied.`;
      } else {
        coupon = { offer, discount };
        seasonal = null;
      }
    }
  }

  const seasonalDiscountPaise = seasonal?.discount ?? 0;
  const couponDiscountPaise = coupon?.discount ?? 0;
  const supplyType: SupplyType = company.rows[0].state_code.trim() === settings.sellerStateCode.trim() ? "intra" : "inter";
  const tax = taxOn(Math.max(0, base - seasonalDiscountPaise - couponDiscountPaise), price.taxPercent, supplyType);
  return {
    price,
    settings,
    quote: {
      planId: price.planId,
      planCode: price.planCode,
      planName: price.planName,
      planPriceId: price.priceId,
      intervalUnit: price.intervalUnit,
      intervalCount: price.intervalCount,
      baseAmountPaise: base,
      seasonalOffer: seasonal ? applied(seasonal.offer) : null,
      seasonalDiscountPaise,
      couponOffer: coupon ? applied(coupon.offer) : null,
      couponDiscountPaise,
      taxPercent: price.taxPercent,
      supplyType,
      ...tax,
      notice,
      amounts: {
        base: rupees(base),
        seasonalDiscount: rupees(seasonalDiscountPaise),
        couponDiscount: rupees(couponDiscountPaise),
        taxable: rupees(tax.taxableAmountPaise),
        cgst: rupees(tax.cgstPaise),
        sgst: rupees(tax.sgstPaise),
        igst: rupees(tax.igstPaise),
        totalTax: rupees(tax.totalTaxPaise),
        total: rupees(tax.totalAmountPaise),
      },
    },
  };
}

// A purchase is a paid order the shop paid for or redeemed a coupon on; an admin's free comp does not count.
async function hasPurchased(db: Queryable, companyId: string): Promise<boolean> {
  const result = await db.query(
    `SELECT 1 FROM billing_orders
     WHERE company_id = $1 AND status IN ('paid', 'refunded') AND (total_amount_paise > 0 OR payment_method = 'free_coupon')
     LIMIT 1`,
    [companyId],
  );
  return (result.rowCount ?? 0) > 0;
}

function couponReason(offer: OfferRow, planId: string, purchased: boolean, now: number): string | null {
  if (!offer.is_active) return "This coupon is no longer active";
  if (offer.starts_at && offer.starts_at.getTime() > now) return "This coupon has not started yet";
  if (offer.ends_at && offer.ends_at.getTime() <= now) return "This coupon has expired";
  if (offer.plan_id && offer.plan_id !== planId) return "This coupon does not apply to this plan";
  return capReason(offer, purchased);
}

function capReason(offer: OfferRow, purchased: boolean): string | null {
  if (offer.first_purchase_only && purchased) return "This coupon is valid only on the first subscription purchase";
  if (offer.max_redemptions !== null && offer.used >= offer.max_redemptions) return "This coupon has reached its redemption limit";
  if (offer.used_here >= offer.max_per_company) return "This business has already used this coupon";
  return null;
}

export function discountOf(offer: OfferRow): Discount {
  return {
    discountType: offer.discount_type,
    discountPercent: offer.discount_percent === null ? null : Number(offer.discount_percent),
    discountAmountPaise: offer.discount_amount_paise,
    maxDiscountPaise: offer.max_discount_paise,
  };
}

function applied(offer: OfferRow): AppliedOffer {
  const discount = discountOf(offer);
  return { id: offer.id, kind: offer.kind, name: offer.name, code: offer.code, ...discount };
}

export function couponCodeOf(value: unknown): string | null {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "string") throw new BadRequestException("couponCode must be a string");
  const code = value.trim().toUpperCase();
  return code === "" ? null : code;
}

function money(paise: number): string {
  return new Intl.NumberFormat("en-IN", { minimumFractionDigits: 0, maximumFractionDigits: 2 }).format(paise / 100);
}
