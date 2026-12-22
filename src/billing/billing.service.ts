import { BadRequestException, Injectable, Logger, NotFoundException, ServiceUnavailableException } from "@nestjs/common";
import type { PoolClient } from "pg";
import { knownFields } from "../common/body";
import { isUuid, MembershipService } from "../company/membership.service";
import { Database } from "../db/database";
import type { AuthUser } from "../rate-limit/document-post.decorator";
import {
  appendNote,
  assertSellerReady,
  billingFor,
  buyerOf,
  finalizePaidOrder,
  insertOrder,
  orderSelect,
  readOrder,
  sellerReady,
  toOrder,
  type BillingOrder,
  type CompanyBilling,
  type OrderRow,
} from "./billing-store";
import { invoicePdf } from "./invoice-pdf";
import { buildQuote, couponCodeOf, type Quote } from "./quote";
import { RazorpayClient } from "./razorpay.client";

export type Checkout =
  | { mode: "free_activated"; order: BillingOrder; billing: CompanyBilling }
  | {
      mode: "razorpay";
      orderId: string;
      razorpayOrderId: string;
      keyId: string;
      amountPaise: number;
      currency: "INR";
      prefill: { name: string; email: string; contact: string };
      companyName: string;
      description: string;
    };

type RazorpayEvent = {
  event?: string;
  payload?: {
    payment?: { entity?: { id?: string; order_id?: string; amount?: number; currency?: string; error_description?: string | null } };
    order?: { entity?: { id?: string } };
    refund?: { entity?: { id?: string; payment_id?: string; amount?: number } };
  };
};

const quoteFields = ["couponCode", "planId"];
const verifyFields = ["orderId", "razorpayOrderId", "razorpayPaymentId", "razorpaySignature"];

@Injectable()
export class BillingService {
  private readonly logger = new Logger(BillingService.name);

  constructor(
    private readonly database: Database,
    private readonly membership: MembershipService,
    private readonly razorpay: RazorpayClient,
  ) {}

  async status(userId: string, companyId: string) {
    await this.membership.requireMember(userId, companyId);
    const pool = this.database.pool;
    const [billing, context, orders] = await Promise.all([
      billingFor(pool, companyId),
      buildQuote(pool, companyId, null, null),
      pool.query<OrderRow>(`${orderSelect} WHERE o.company_id = $1 ORDER BY o.created_at DESC, o.id LIMIT 20`, [companyId]),
    ]);
    return {
      billing,
      plan: {
        id: context.price.planId,
        code: context.price.planCode,
        name: context.price.planName,
        description: context.price.planDescription,
        amountPaise: context.price.amountPaise,
        taxPercent: context.price.taxPercent,
        intervalUnit: context.price.intervalUnit,
        intervalCount: context.price.intervalCount,
      },
      quote: context.quote,
      onlinePaymentEnabled: this.razorpay.isConfigured() && sellerReady(context.settings),
      orders: orders.rows.map(toOrder),
    };
  }

  async quote(userId: string, companyId: string, body: unknown): Promise<Quote> {
    await this.membership.requireOwner(userId, companyId);
    const input = quoteInput(body);
    return (await buildQuote(this.database.pool, companyId, input.planId, input.couponCode)).quote;
  }

  async checkout(user: AuthUser, companyId: string, body: unknown): Promise<Checkout> {
    await this.membership.requireOwner(user.id, companyId);
    const input = quoteInput(body);
    const client = await this.database.pool.connect();
    let orderId: string;
    let quote: Quote;
    let buyer: Awaited<ReturnType<typeof buyerOf>>;
    try {
      await client.query("BEGIN");
      await client.query("SELECT id FROM company WHERE id = $1 FOR UPDATE", [companyId]);
      const context = await buildQuote(client, companyId, input.planId, input.couponCode);
      quote = context.quote;
      const free = quote.totalAmountPaise === 0;
      if (!free) {
        assertSellerReady(context.settings);
        if (!this.razorpay.isConfigured()) throw new ServiceUnavailableException("Online payment is not configured");
      }
      orderId = await insertOrder(
        client,
        {
          companyId,
          userId: user.id,
          price: context.price,
          status: "created",
          paymentMethod: free ? "free_coupon" : "razorpay",
          baseAmountPaise: quote.baseAmountPaise,
          seasonalOfferId: quote.seasonalOffer?.id ?? null,
          seasonalOfferName: quote.seasonalOffer?.name ?? null,
          seasonalDiscountPaise: quote.seasonalDiscountPaise,
          couponOfferId: quote.couponOffer?.id ?? null,
          couponCode: quote.couponOffer?.code ?? null,
          couponDiscountPaise: quote.couponDiscountPaise,
          supplyType: quote.supplyType,
          tax: quote,
          durationDays: null,
          manualReference: "",
          note: "",
        },
        context.settings,
      );
      if (free) await finalizePaidOrder(client, orderId);
      buyer = await buyerOf(client, companyId);
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }

    const pool = this.database.pool;
    if (quote.totalAmountPaise === 0) {
      return { mode: "free_activated", order: (await readOrder(pool, orderId))!, billing: await billingFor(pool, companyId) };
    }
    let razorpayOrderId: string;
    try {
      razorpayOrderId = (await this.razorpay.createOrder({ amountPaise: quote.totalAmountPaise, receipt: orderId, notes: { companyId, orderId } })).id;
    } catch (error) {
      await pool.query("UPDATE billing_orders SET status = 'failed', updated_at = now() WHERE id = $1", [orderId]);
      await appendNote(pool, orderId, "The payment gateway did not create an order");
      throw error;
    }
    await pool.query("UPDATE billing_orders SET razorpay_order_id = $2, updated_at = now() WHERE id = $1", [orderId, razorpayOrderId]);
    return {
      mode: "razorpay",
      orderId,
      razorpayOrderId,
      keyId: this.razorpay.keyId,
      amountPaise: quote.totalAmountPaise,
      currency: "INR",
      prefill: { name: user.fullName, email: user.email, contact: buyer?.phone ?? "" },
      companyName: buyer?.legal_name ?? "",
      description: `${quote.planName}, 1 business`,
    };
  }

  async verify(userId: string, companyId: string, body: unknown): Promise<{ order: BillingOrder; billing: CompanyBilling }> {
    await this.membership.requireOwner(userId, companyId);
    if (!body || typeof body !== "object" || Array.isArray(body)) throw new BadRequestException("Expected an object");
    const input = knownFields(body as Record<string, unknown>, verifyFields);
    const [orderId, razorpayOrderId, razorpayPaymentId, signature] = verifyFields.map((field) => {
      const value = input[field];
      if (typeof value !== "string" || value.trim() === "") throw new BadRequestException(`${field} is required`);
      return value.trim();
    });
    if (!isUuid(orderId)) throw new BadRequestException("Invalid order id");
    const order = await readOrder(this.database.pool, orderId, companyId);
    if (!order) throw new NotFoundException("Order not found");
    if (order.razorpayOrderId !== razorpayOrderId) throw new BadRequestException("This payment is not for this order");
    if (!this.razorpay.checkoutSignatureValid(razorpayOrderId, razorpayPaymentId, signature)) {
      throw new BadRequestException("Invalid payment signature");
    }
    if (order.status === "refunded" || order.status === "cancelled") throw new BadRequestException(`This order is ${order.status}`);
    await this.inTransaction((client) => finalizePaidOrder(client, orderId, { paymentId: razorpayPaymentId, signature }));
    return { order: (await readOrder(this.database.pool, orderId))!, billing: await billingFor(this.database.pool, companyId) };
  }

  async invoice(userId: string, companyId: string, orderId: string): Promise<{ fileName: string; data: Buffer }> {
    await this.membership.requireMember(userId, companyId);
    return this.invoiceOf(orderId, companyId);
  }

  async invoiceOf(orderId: string, companyId: string | null): Promise<{ fileName: string; data: Buffer }> {
    if (!isUuid(orderId)) throw new BadRequestException("Invalid order id");
    const order = await readOrder(this.database.pool, orderId, companyId);
    if (!order || !order.invoiceNo) throw new NotFoundException("Invoice not found");
    return { fileName: `mRetail-Invoice-${order.invoiceNo.replaceAll("/", "-")}.pdf`, data: await invoicePdf(order) };
  }

  async webhook(rawBody: Buffer | undefined, signature: string | undefined, eventId: string | undefined): Promise<{ received: true; duplicate?: true }> {
    if (!this.razorpay.webhookConfigured()) throw new ServiceUnavailableException("Webhook is not configured");
    if (!rawBody || !signature || !this.razorpay.webhookSignatureValid(rawBody, signature)) {
      throw new BadRequestException("Invalid webhook signature");
    }
    let event: RazorpayEvent;
    try {
      event = JSON.parse(rawBody.toString("utf8")) as RazorpayEvent;
    } catch {
      throw new BadRequestException("Webhook body must be JSON");
    }
    const type = String(event.event ?? "");
    const payment = event.payload?.payment?.entity;
    const id = eventId?.trim() || `${type}:${payment?.id ?? event.payload?.refund?.entity?.id ?? ""}`;
    const fresh = await this.inTransaction(async (client) => {
      const inserted = await client.query(
        "INSERT INTO billing_webhook_events (event_id, event_type, payload) VALUES ($1, $2, $3) ON CONFLICT (event_id) DO NOTHING RETURNING event_id",
        [id, type, event],
      );
      if (inserted.rowCount === 0) return false;
      await this.handleEvent(client, type, event);
      return true;
    });
    return fresh ? { received: true } : { received: true, duplicate: true };
  }

  private async handleEvent(client: PoolClient, type: string, event: RazorpayEvent): Promise<void> {
    const payment = event.payload?.payment?.entity;
    if (type === "payment.captured" || type === "order.paid") {
      const razorpayOrderId = payment?.order_id ?? event.payload?.order?.entity?.id;
      const order = await this.orderByRazorpay(client, razorpayOrderId);
      if (!order || !payment?.id) return;
      if (payment.amount !== order.total_amount_paise || payment.currency !== "INR") {
        this.logger.warn(`Razorpay payment ${payment.id} amount ${payment.amount} ${payment.currency} does not match order ${order.id}`);
        await appendNote(client, order.id, `Payment ${payment.id} of ${payment.amount} paise ${payment.currency} does not match the order total; not activated`);
        return;
      }
      await finalizePaidOrder(client, order.id, { paymentId: payment.id, signature: null });
    } else if (type === "payment.failed") {
      const order = await this.orderByRazorpay(client, payment?.order_id);
      if (order && order.status === "created") {
        await appendNote(client, order.id, `Payment ${payment?.id ?? ""} failed: ${payment?.error_description ?? "no reason given"}`);
      }
    } else if (type === "refund.processed") {
      const refund = event.payload?.refund?.entity;
      if (!refund?.payment_id) return;
      const found = await client.query<{ id: string }>(
        "SELECT id FROM billing_orders WHERE razorpay_payment_id = $1 AND status = 'paid' FOR UPDATE",
        [refund.payment_id],
      );
      const orderId = found.rows[0]?.id;
      if (!orderId) return;
      await client.query("UPDATE billing_orders SET status = 'refunded', updated_at = now() WHERE id = $1", [orderId]);
      await appendNote(client, orderId, `Refund ${refund.id ?? ""} of ${refund.amount ?? 0} paise processed by Razorpay; the subscription was left as it is`);
    }
  }

  private async orderByRazorpay(client: PoolClient, razorpayOrderId: string | undefined) {
    if (!razorpayOrderId) return null;
    const result = await client.query<{ id: string; status: string; total_amount_paise: number }>(
      "SELECT id, status, total_amount_paise FROM billing_orders WHERE razorpay_order_id = $1 FOR UPDATE",
      [razorpayOrderId],
    );
    return result.rows[0] ?? null;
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

function quoteInput(body: unknown): { couponCode: string | null; planId: string | null } {
  const input = body === undefined || body === null ? {} : body;
  if (typeof input !== "object" || Array.isArray(input)) throw new BadRequestException("Expected an object");
  const fields = knownFields(input as Record<string, unknown>, quoteFields);
  const planId = fields.planId === undefined || fields.planId === null || fields.planId === "" ? null : fields.planId;
  if (planId !== null && (typeof planId !== "string" || !isUuid(planId))) throw new BadRequestException("planId must be a plan id");
  return { couponCode: couponCodeOf(fields.couponCode), planId: planId as string | null };
}
