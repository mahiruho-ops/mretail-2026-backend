import type { INestApplication } from "@nestjs/common";
import { DocumentBuilder, SwaggerModule, type OpenAPIObject } from "@nestjs/swagger";
import { APP_VERSION } from "./common/app-version";

// Controllers take raw `unknown` bodies and validate in services, so request examples and query
// parameters are added here by route instead of with DTO decorators.

const ID = "00000000-0000-0000-0000-000000000000";

const bodies: Record<string, unknown> = {
  "POST /companies": {
    legalName: "Sharma Medical Store",
    address: "12 Station Road, Pune",
    stateCode: "27",
    stateName: "Maharashtra",
    gstin: "27ABCDE1234F1Z0",
    phone: "9800000000",
    retailTaxMode: "inclusive",
    wholesaleTaxMode: "exclusive",
  },
  "PATCH /companies/{companyId}": { phone: "9811111111", retailTaxMode: "inclusive" },
  "POST /companies/{companyId}/units": { name: "strip of 10", code: "STRIP10", baseUnitId: ID, factor: 10 },
  "PATCH /companies/{companyId}/units/{id}": { name: "strip", isActive: true },
  "POST /companies/{companyId}/products": {
    type: "physical",
    name: "Paracetamol 500mg",
    sku: "PARA-500",
    unitId: ID,
    hsn: "3004",
    gstPercent: 12,
    trackBatch: true,
    trackExpiry: true,
  },
  "PATCH /companies/{companyId}/products/{id}": { name: "Paracetamol 500mg tablet", gstPercent: 12, isActive: true },
  "POST /companies/{companyId}/customers": {
    name: "Ravi Traders",
    phone: "9822222222",
    address: "4 MG Road, Pune",
    stateCode: "27",
    stateName: "Maharashtra",
    gstin: "27AAAPL1234C1ZE",
  },
  "PATCH /companies/{companyId}/customers/{id}": { phone: "9833333333", isActive: true },
  "POST /companies/{companyId}/suppliers": {
    name: "Karnataka Pharma Distributors",
    phone: "9844444444",
    address: "Bengaluru",
    stateCode: "29",
    stateName: "Karnataka",
    gstin: "29AABCK1234M1ZG",
  },
  "PATCH /companies/{companyId}/suppliers/{id}": { phone: "9855555555", isActive: true },
  "POST /companies/{companyId}/staff": { name: "Asha Patil", phone: "9866666666" },
  "PATCH /companies/{companyId}/staff/{id}": { isActive: false },
  "PATCH /companies/{companyId}/document-series/{docType}": { prefix: "BIL", fy: "2026-27" },
  "POST /companies/{companyId}/opening-stocks": {
    docDate: "2026-11-30",
    note: "stock on go-live day",
    lines: [{ productId: ID, unitId: ID, qty: 100, unitCost: 1.5, mrp: 2.5, batchNo: "PCM2611", expiryDate: "2028-06-30" }],
  },
  "PATCH /companies/{companyId}/opening-stocks/{id}": {
    docDate: "2026-11-30",
    lines: [{ productId: ID, unitId: ID, qty: 120, unitCost: 1.5, batchNo: "PCM2611", expiryDate: "2028-06-30" }],
  },
  "POST /companies/{companyId}/purchase-bills": {
    supplierId: ID,
    docDate: "2026-11-30",
    note: "supplier bill KPD/1182",
    taxMode: "exclusive",
    discountAmount: 20,
    creditToApply: 0,
    lines: [{ productId: ID, unitId: ID, qty: 10, rate: 100, discountAmount: 0, mrp: 150, gstPercent: 12, batchNo: "PCM2611", expiryDate: "2028-06-30" }],
    payments: [{ mode: "bank", amount: 500, referenceNo: "NEFT998877" }],
  },
  "PATCH /companies/{companyId}/purchase-bills/{id}": { payments: [{ mode: "upi", amount: 1120, upiId: "supplier@okaxis" }] },
  "POST /companies/{companyId}/payments": {
    purchaseBillId: ID,
    docDate: "2026-11-30",
    mode: "upi",
    amount: 620,
    referenceNo: "UTR432198765432",
    upiId: "supplier@okaxis",
  },
  "PATCH /companies/{companyId}/payments/{id}": { amount: 600 },
  "POST /companies/{companyId}/debit-notes": {
    purchaseBillId: ID,
    docDate: "2026-11-30",
    lines: [
      { purchaseLineId: ID, qty: 2 },
      { purchaseLineId: ID, qty: 0, amount: 50 },
    ],
  },
  "PATCH /companies/{companyId}/debit-notes/{id}": { lines: [{ purchaseLineId: ID, qty: 1 }] },
  "POST /companies/{companyId}/sale-invoices": {
    customerId: ID,
    staffId: ID,
    docDate: "2026-11-30",
    saleType: "retail",
    discountAmount: 4,
    creditToApply: 0,
    lines: [
      { productId: ID, unitId: ID, qty: 2, rate: 112, discountAmount: 0 },
      { productId: ID, unitId: ID, qty: 1, rate: 30, lotId: ID },
    ],
    receipts: [
      { mode: "cash", amount: 154 },
      { mode: "card", amount: 100, cardLast4: "4242", cardNetwork: "visa", referenceNo: "RRN123456" },
    ],
  },
  "PATCH /companies/{companyId}/sale-invoices/{id}": { taxMode: "exclusive", receipts: [{ mode: "upi", amount: 100 }] },
  "POST /companies/{companyId}/receipts": {
    saleInvoiceId: ID,
    docDate: "2026-11-30",
    mode: "card",
    amount: 100,
    cardLast4: "4242",
    cardNetwork: "visa",
    referenceNo: "RRN123456",
  },
  "PATCH /companies/{companyId}/receipts/{id}": { amount: 80 },
  "POST /companies/{companyId}/credit-notes": {
    saleInvoiceId: ID,
    docDate: "2026-11-30",
    lines: [
      { saleLineId: ID, qty: 1 },
      { saleLineId: ID, qty: 0, amount: 20 },
    ],
  },
  "PATCH /companies/{companyId}/credit-notes/{id}": { lines: [{ saleLineId: ID, qty: 1 }] },
  "POST /companies/{companyId}/billing/quote": { couponCode: "DIWALI20" },
  "POST /companies/{companyId}/billing/checkout": { couponCode: "DIWALI20" },
  "POST /companies/{companyId}/billing/verify": {
    orderId: ID,
    razorpayOrderId: "order_Nx1",
    razorpayPaymentId: "pay_Nx1",
    razorpaySignature: "hex HMAC from Razorpay Checkout",
  },
  "PATCH /admin/billing/settings": {
    trialEnabled: true,
    trialDays: 14,
    gracePeriodDays: 0,
    sellerGstin: "19ABCDE1234F1Z5",
    sellerStateCode: "19",
    sellerStateName: "West Bengal",
    sellerAddress: "1 Park Street, Kolkata 700016",
  },
  "POST /admin/billing/offers": {
    kind: "coupon",
    name: "Diwali 20%",
    code: "DIWALI20",
    discountType: "percent",
    discountPercent: 20,
    maxDiscountPaise: 300000,
    startsAt: "2026-10-15T00:00:00+05:30",
    endsAt: "2026-11-15T00:00:00+05:30",
    maxRedemptions: 500,
    maxPerCompany: 1,
    firstPurchaseOnly: false,
    stackableWithSeasonal: false,
  },
  "PATCH /admin/billing/offers/{offerId}": { isActive: false },
  "POST /admin/billing/companies/{companyId}/activate": { amountPaidPaise: 1416000, manualReference: "UTR 412345678901", note: "NEFT received" },
  "POST /admin/billing/companies/{companyId}/cancel": { note: "Refunded on request" },
  "POST /webhooks/razorpay": {
    entity: "event",
    event: "payment.captured",
    payload: { payment: { entity: { id: "pay_Nx1", order_id: "order_Nx1", amount: 1416000, currency: "INR", status: "captured" } } },
  },
};

type Schema = Record<string, unknown>;

const text = (description?: string): Schema => ({ type: "string", ...(description ? { description } : {}) });
const id = (description: string): Schema => ({ type: "string", format: "uuid", description });
const day = (description = "YYYY-MM-DD"): Schema => ({ type: "string", format: "date", description });
const amount = (description: string): Schema => ({ type: "number", minimum: 0, description });
const flag = (description: string): Schema => ({ type: "boolean", description });
const choice = (values: unknown[], description?: string): Schema => ({ enum: values, ...(description ? { description } : {}) });
const list = (items: Schema): Schema => ({ type: "array", items });
const object = (properties: Record<string, Schema>, required: string[] = []): Schema => ({
  type: "object",
  additionalProperties: false,
  ...(required.length ? { required } : {}),
  properties,
});
const nullable = (schema: Schema): Schema => ({ ...schema, nullable: true });
const partial = (schema: Schema, description: string, fixed: string[] = []): Schema => {
  const { required: _required, properties, ...rest } = schema;
  const editable = Object.fromEntries(Object.entries(properties as Record<string, Schema>).filter(([key]) => !fixed.includes(key)));
  return { ...rest, properties: editable, description };
};

const gstin = text("15 characters: 2-digit state code, PAN, entity, Z, check character. The state code must match stateCode");
const stateCode = text("2-digit GST state code, e.g. 27 Maharashtra, 29 Karnataka");
const hsn = text("HSN for goods or SAC for services: 4, 6, or 8 digits");
const gstPercent = choice([0, 5, 12, 18, 28], "GST slab");
const taxMode = choice(["inclusive", "exclusive"], "inclusive: rate includes GST; exclusive: GST is added");
const mode = choice(["cash", "upi", "card", "bank"]);
const cardNetworks = ["visa", "mastercard", "rupay", "amex", "other"];
const paymentDetails = {
  referenceNo: nullable(text("UTR, RRN, auth code, or bank reference; up to 100 characters. Not for cash")),
  upiId: nullable(text("payer or payee UPI ID like name@bank; upi only")),
  cardLast4: nullable(text("last 4 digits of the card; card only. Never send the full card number, CVV, or expiry")),
  cardNetwork: nullable(choice(cardNetworks, "card only; any case, saved in lower case")),
};
const detailsRule =
  "Optional details must fit the mode; \"\" or null clears one. On a draft update, details not sent stay when they fit the new mode and are cleared otherwise.";
const qty = { type: "number", minimum: 0, exclusiveMinimum: true, description: "in the line unit, up to 3 decimals" };
const docLock = "Draft only; a posted document cannot change.";

const company = object(
  {
    legalName: text(),
    address: text(),
    stateCode,
    stateName: text(),
    gstin,
    phone: text(),
    retailTaxMode: { ...taxMode, default: "inclusive" },
    wholesaleTaxMode: { ...taxMode, default: "exclusive" },
    separateServiceSeries: {
      ...flag(
        "default false. When true, an all-service sale is numbered in the service_sale_invoice series (SRV) and a sale cannot mix physical products and services. Turning it on gives 409 if the service prefix is used by another document type this year",
      ),
      default: false,
    },
  },
  ["legalName", "stateCode", "stateName", "gstin"],
);
const unit = object(
  {
    name: text("unique in the shop"),
    code: text("letters and digits, unique in the shop"),
    baseUnitId: nullable(id("omit for a base unit; a derived unit points at a base unit, never at another derived unit")),
    factor: { type: "number", minimum: 0, exclusiveMinimum: true, description: "base units in one of this unit, up to 3 decimals; 1 for a base unit" },
    isActive: flag("patch only"),
  },
  ["name", "code"],
);
const product = object(
  {
    type: choice(["physical", "service"]),
    name: text(),
    sku: text("unique in the shop"),
    unitId: id("a base unit of this shop"),
    hsn,
    gstPercent,
    trackBatch: { ...flag("physical only; cannot be turned on once the product is on a document"), default: false },
    trackExpiry: { ...flag("physical only; cannot be turned on once the product is on a document"), default: false },
    servicePrice: nullable(
      amount("service only: default selling rate that POS pre-fills, up to 2 decimals. Editable even after use. Cleared when an unused service becomes physical"),
    ),
    isActive: flag("patch only"),
  },
  ["type", "name", "sku", "unitId", "hsn", "gstPercent"],
);
const party = object(
  {
    name: text(),
    phone: text(),
    address: text(),
    stateCode: nullable(stateCode),
    stateName: nullable(text()),
    gstin: nullable(gstin),
    isActive: flag("patch only. The Cash customer stays active and cannot have a GSTIN or state"),
  },
  ["name"],
);
const staff = object(
  {
    name: text("unique among active staff of the shop"),
    phone: text(),
    isActive: { ...flag("Inactive staff stay on posted invoices but cannot be picked"), default: true },
  },
  ["name"],
);
const openingLine = object(
  {
    productId: id("physical product"),
    unitId: id("the product base unit or a unit derived from it"),
    qty,
    unitCost: amount("cost per line unit; at most mrp"),
    mrp: nullable(amount("printed MRP including GST per line unit; null for loose items. Sales from this lot cannot exceed it")),
    hsn: { ...hsn, description: "defaults to the product HSN" },
    gstPercent: { ...gstPercent, description: "defaults to the product GST" },
    batchNo: text("required when the product tracks batches"),
    expiryDate: day("required when the product tracks expiry"),
  },
  ["productId", "unitId", "qty", "unitCost"],
);
const openingStock = object({ docDate: day(), note: text(), lines: list(openingLine) }, ["docDate"]);
const money = {
  ...object({ mode, amount: amount("rupees"), docDate: day("defaults to the document date"), note: text(), ...paymentDetails }, ["mode", "amount"]),
  description: detailsRule,
};
const purchaseLine = object(
  {
    productId: id("physical product"),
    unitId: id("the product base unit or a unit derived from it"),
    qty,
    rate: amount("per line unit; 0 for a free item"),
    discountAmount: amount("line discount in rupees, at most qty * rate"),
    mrp: nullable(
      amount("printed MRP including GST per line unit; null for loose items. The line total after both discounts and GST cannot exceed qty * mrp"),
    ),
    hsn: { ...hsn, description: "defaults to the product HSN" },
    gstPercent: { ...gstPercent, description: "defaults to the product GST" },
    batchNo: text("required when the product tracks batches"),
    expiryDate: day("required when the product tracks expiry"),
  },
  ["productId", "unitId", "qty", "rate"],
);
const purchaseBill = object(
  {
    supplierId: id("active supplier"),
    docDate: day(),
    taxMode: { ...taxMode, default: "exclusive" },
    note: text(),
    discountAmount: {
      ...amount("bill discount in rupees, before GST; split across lines in proportion to their value after line discounts. At most that subtotal"),
      default: 0,
    },
    creditToApply: amount("supplier credit from debit notes to use on this bill"),
    lines: list(purchaseLine),
    payments: list(money),
  },
  ["supplierId", "docDate"],
);
const payment = {
  ...object({ purchaseBillId: id("posted purchase bill"), docDate: day(), mode, amount: amount("at most the bill due"), note: text(), ...paymentDetails }, [
    "purchaseBillId",
    "docDate",
    "mode",
    "amount",
  ]),
  description: detailsRule,
};
const noteLine = (sourceLine: string, source: string) =>
  object(
    {
      [sourceLine]: id(`a line of the ${source}; each line once per note`),
      qty: { type: "number", minimum: 0, description: "goods returned in the line unit; 0 for a price cut" },
      amount: amount("price cut in rupees; required when qty is 0"),
    },
    [sourceLine, "qty"],
  );
const debitNote = object({ purchaseBillId: id("posted purchase bill"), docDate: day(), note: text(), lines: list(noteLine("purchaseLineId", "purchase bill")) }, [
  "purchaseBillId",
  "docDate",
]);
const saleLine = object(
  {
    productId: id("active product"),
    unitId: id("the product base unit or a unit derived from it"),
    qty,
    rate: amount("per line unit; 0 for a free item. With a lot MRP, the line total after both discounts and GST cannot exceed it"),
    discountAmount: amount("line discount in rupees, at most qty * rate; split across lots"),
    gstPercent: { ...gstPercent, description: "defaults to the lot GST for goods or the product GST for a service" },
    lotId: id("required for batch-tracked products; otherwise stock is taken from the nearest unexpired expiry"),
  },
  ["productId", "unitId", "qty", "rate"],
);
const saleInvoice = object(
  {
    customerId: id("active customer; the Cash customer must be paid in full"),
    staffId: nullable(id("optional active staff member; null clears it. Fixed once the invoice is posted")),
    docDate: day(),
    saleType: { ...choice(["retail", "wholesale"]), default: "retail" },
    taxMode: { ...taxMode, description: "defaults to the shop setting for the sale type" },
    note: text(),
    discountAmount: {
      ...amount("bill discount in rupees, before GST; split across lines in proportion to their value after line discounts. At most that subtotal"),
      default: 0,
    },
    creditToApply: amount("customer credit from credit notes; for the Cash customer only same-day credit"),
    lines: list(saleLine),
    receipts: list(money),
  },
  ["customerId", "docDate"],
);
const receipt = {
  ...object({ saleInvoiceId: id("posted sale invoice"), docDate: day(), mode, amount: amount("at most the invoice due"), note: text(), ...paymentDetails }, [
    "saleInvoiceId",
    "docDate",
    "mode",
    "amount",
  ]),
  description: detailsRule,
};
const creditNote = object({ saleInvoiceId: id("posted sale invoice"), docDate: day(), note: text(), lines: list(noteLine("saleLineId", "sale invoice")) }, [
  "saleInvoiceId",
  "docDate",
]);

const billingQuoteIn = object({
  couponCode: text("optional; spaces and case are ignored"),
  planId: id("optional; default the default plan"),
});
const offerIn = object(
  {
    kind: choice(["seasonal", "coupon"], "seasonal applies by itself in its window (no code); coupon needs code"),
    name: text(),
    code: text("coupons only: 3 to 32 letters, digits, hyphens or underscores, saved in capitals"),
    description: text(),
    discountType: choice(["percent", "flat"]),
    discountPercent: { type: "number", minimum: 0, exclusiveMinimum: true, maximum: 100, description: "percent only, up to 2 decimals" },
    discountAmountPaise: { type: "integer", minimum: 1, description: "flat only" },
    maxDiscountPaise: nullable({ type: "integer", minimum: 1, description: "percent only: cap on the discount" }),
    planId: nullable(id("only for this plan; null for every plan")),
    startsAt: nullable(text("date and time with offset, e.g. 2026-10-15T00:00:00+05:30; null starts now")),
    endsAt: nullable(text("date and time with offset; null never ends")),
    maxRedemptions: nullable({ type: "integer", minimum: 1, description: "across all businesses; null for no limit" }),
    maxPerCompany: { type: "integer", minimum: 1, default: 1 },
    firstPurchaseOnly: { ...flag("only for a business with no earlier paid or coupon purchase; admin comps do not count"), default: false },
    stackableWithSeasonal: { ...flag("true: applies after the seasonal discount. false: the bigger of the two applies"), default: false },
    isActive: { type: "boolean", default: true },
  },
  ["kind", "name", "discountType"],
);

const schemas: Record<string, Schema> = {
  "POST /companies": company,
  "PATCH /companies/{companyId}": partial(company, "Send only the fields to change. gstin and stateCode must still match after the change."),
  "POST /companies/{companyId}/units": unit,
  "PATCH /companies/{companyId}/units/{id}": partial(unit, "Send only the fields to change. baseUnitId and factor cannot change.", ["baseUnitId", "factor"]),
  "POST /companies/{companyId}/products": product,
  "PATCH /companies/{companyId}/products/{id}": partial(product, "Send only the fields to change."),
  "POST /companies/{companyId}/customers": party,
  "PATCH /companies/{companyId}/customers/{id}": partial(party, "Send only the fields to change. gstin and stateCode must still match after the change."),
  "POST /companies/{companyId}/suppliers": party,
  "PATCH /companies/{companyId}/suppliers/{id}": partial(party, "Send only the fields to change. gstin and stateCode must still match after the change."),
  "POST /companies/{companyId}/staff": staff,
  "PATCH /companies/{companyId}/staff/{id}": partial(staff, "Send only the fields to change."),
  "PATCH /companies/{companyId}/document-series/{docType}": {
    ...object(
      {
        prefix: text("1 to 3 letters, digits, or hyphens, saved in capitals. Keeps PREFIX/2026-27/0001 within the 16 characters GST allows"),
        fy: text("financial year like 2026-27; default the current one. Cannot change once a document of this type is posted in that year"),
      },
      ["prefix"],
    ),
    description:
      "docType is opening_stock, purchase_bill, payment, debit_note, sale_invoice, service_sale_invoice, receipt, or credit_note. service_sale_invoice (default SRV) is used only when the company's separateServiceSeries is on. A prefix used by another type in the same year is refused. A later year starts with the latest earlier prefix.",
  },
  "POST /companies/{companyId}/opening-stocks": openingStock,
  "PATCH /companies/{companyId}/opening-stocks/{id}": partial(openingStock, `${docLock} lines replaces all lines.`),
  "POST /companies/{companyId}/purchase-bills": purchaseBill,
  "PATCH /companies/{companyId}/purchase-bills/{id}": partial(purchaseBill, `${docLock} lines and payments each replace the whole list.`),
  "POST /companies/{companyId}/payments": payment,
  "PATCH /companies/{companyId}/payments/{id}": partial(payment, `${docLock} ${detailsRule}`, ["purchaseBillId"]),
  "POST /companies/{companyId}/debit-notes": debitNote,
  "PATCH /companies/{companyId}/debit-notes/{id}": partial(debitNote, `${docLock} lines replaces all lines.`, ["purchaseBillId"]),
  "POST /companies/{companyId}/sale-invoices": saleInvoice,
  "PATCH /companies/{companyId}/sale-invoices/{id}": partial(saleInvoice, `${docLock} lines and receipts each replace the whole list.`),
  "POST /companies/{companyId}/receipts": receipt,
  "PATCH /companies/{companyId}/receipts/{id}": partial(receipt, `${docLock} ${detailsRule}`, ["saleInvoiceId"]),
  "POST /companies/{companyId}/credit-notes": creditNote,
  "PATCH /companies/{companyId}/credit-notes/{id}": partial(creditNote, `${docLock} lines replaces all lines.`, ["saleInvoiceId"]),
  "POST /companies/{companyId}/billing/quote": billingQuoteIn,
  "POST /companies/{companyId}/billing/checkout": billingQuoteIn,
  "POST /companies/{companyId}/billing/verify": object(
    {
      orderId: id("orderId from checkout"),
      razorpayOrderId: text("razorpay_order_id from the Checkout success handler"),
      razorpayPaymentId: text("razorpay_payment_id from the Checkout success handler"),
      razorpaySignature: text("razorpay_signature from the Checkout success handler"),
    },
    ["orderId", "razorpayOrderId", "razorpayPaymentId", "razorpaySignature"],
  ),
  "PATCH /admin/billing/settings": {
    ...object({
      trialEnabled: flag("a new user's first company gets a trial while this is on"),
      trialDays: { type: "integer", minimum: 1, maximum: 365 },
      gracePeriodDays: { type: "integer", minimum: 0, maximum: 90, description: "days a business stays writable after its subscription ends" },
      sacCode: text("6 digits, default 998314"),
      sellerLegalName: text(),
      sellerGstin: text("the platform's GSTIN; its state code must match sellerStateCode. Empty clears it"),
      sellerStateCode: stateCode,
      sellerStateName: text(),
      sellerAddress: text(),
    }),
    description: "Send only the fields to change. Paid checkout and paid manual activation are refused until sellerGstin and sellerAddress are set.",
  },
  "POST /admin/billing/offers": offerIn,
  "PATCH /admin/billing/offers/{offerId}": partial(
    offerIn,
    "Send only the fields to change. kind cannot change. Once redeemed, code, discountType, discountPercent and discountAmountPaise cannot change either: deactivate it and create a new offer.",
  ),
  "POST /admin/billing/companies/{companyId}/activate": object({
    amountPaidPaise: { type: "integer", minimum: 1, description: "GST-inclusive amount the shop paid offline; split into taxable value and GST and given an MRB invoice" },
    waivePayment: flag("true for a complimentary period: no amount, no invoice"),
    durationDays: { type: "integer", minimum: 1, maximum: 3660, description: "default the plan period (1 year)" },
    manualReference: text("UTR, cheque or other reference, printed on the invoice"),
    note: text(),
  }),
  "POST /admin/billing/companies/{companyId}/cancel": object({ note: text() }),
  "POST /webhooks/razorpay": {
    type: "object",
    description:
      "Razorpay's event as sent, signed in the X-Razorpay-Signature header. Read: event; payload.payment.entity (id, order_id, amount, currency, error_description); payload.order.entity.id; payload.refund.entity (id, payment_id, amount). Other fields are ignored. Try-it-out cannot sign, so it gets 400.",
    properties: {
      event: choice(["payment.captured", "order.paid", "payment.failed", "refund.processed"], "other events are acknowledged and ignored"),
      payload: { type: "object" },
    },
  },
};

const out = (properties: Record<string, Schema>): Schema => ({ type: "object", properties });
const str: Schema = { type: "string" };
const num: Schema = { type: "number" };
const bool: Schema = { type: "boolean" };
const optStr = nullable(str);
const optNum = nullable(num);
const lineMrp = nullable({ type: "number", description: "GST-inclusive MRP per line unit; null when the lot or line has none" });
const docStatus = choice(["draft", "posted"]);
const supplyType = nullable(choice(["intra", "inter"], "set at post"));
const page = (item: Schema): Schema => out({ items: list(item), total: num, limit: num, offset: num });
const money4 = { taxableValue: num, cgstAmount: num, sgstAmount: num, igstAmount: num, lineTotal: num };
const docTotals = { taxableTotal: num, cgstTotal: num, sgstTotal: num, igstTotal: num, roundOff: num, grandTotal: num };
const docHeader = { id: str, status: docStatus, docNo: optStr, docDate: str, fy: optStr, taxMode, supplyType, note: str };
const detailsOut = { referenceNo: optStr, upiId: optStr, cardLast4: optStr, cardNetwork: nullable(choice(cardNetworks)) };
const voucherOut = out({ id: str, status: docStatus, docNo: optStr, docDate: str, mode, amount: num, note: str, ...detailsOut });
const receiptOut = out({
  id: str,
  saleInvoiceId: str,
  saleInvoiceDocNo: optStr,
  customerName: str,
  status: docStatus,
  docNo: optStr,
  docDate: str,
  fy: optStr,
  mode,
  amount: num,
  note: str,
  due: { type: "number", description: "what is still due on the sale invoice" },
  ...detailsOut,
});
const paymentOut = out({
  id: str,
  purchaseBillId: str,
  purchaseBillDocNo: optStr,
  supplierName: str,
  status: docStatus,
  docNo: optStr,
  docDate: str,
  fy: optStr,
  mode,
  amount: num,
  note: str,
  due: { type: "number", description: "what is still due on the purchase bill" },
  ...detailsOut,
});

const productOut = out({
  id: str,
  type: choice(["physical", "service"]),
  name: str,
  sku: str,
  unitId: str,
  hsn: str,
  gstPercent: num,
  trackBatch: bool,
  trackExpiry: bool,
  servicePrice: nullable({ type: "number", description: "service only; default line rate" }),
  nextLotMrp: nullable({ type: "number", description: "MRP per base unit, 4 decimals as on the lot, of the lot a sale would pick next (earliest unexpired expiry, then oldest); null for services, no stock, or no MRP" }),
  isActive: bool,
  createdAt: str,
  updatedAt: str,
  usedOnDocs: bool,
  qtyOnHand: optNum,
  sellableQty: optNum,
  lotCount: optNum,
  hasExpiredLot: nullable(bool),
  hasExpiringSoonLot: nullable(bool),
});
const lotMrp = nullable({ type: "number", description: "GST-inclusive MRP per base unit, 4 decimals; null when the source line had none" });
const lotOut = out({
  id: str,
  productId: str,
  productName: str,
  sku: str,
  unitName: str,
  batchNo: optStr,
  expiryDate: optStr,
  qtyOnHand: num,
  unitCost: num,
  mrp: lotMrp,
  hsn: str,
  gstPercent: num,
  expiryStatus: choice(["expired", "expiring_soon", "valid"]),
  sourceType: choice(["purchase_bill", "opening_stock"]),
  sourceId: str,
  sourceDocNo: str,
  sourceDocDate: str,
});
const docLot = (sourceLine: string) =>
  out({ id: str, productId: str, [sourceLine]: str, batchNo: optStr, expiryDate: optStr, qtyOnHand: num, unitCost: num, mrp: lotMrp, hsn: str, gstPercent: num });
const openingStockOut = out({
  id: str,
  status: docStatus,
  docNo: optStr,
  docDate: str,
  fy: optStr,
  note: str,
  createdBy: str,
  postedBy: optStr,
  postedAt: optStr,
  createdAt: str,
  updatedAt: str,
  lines: list(
    out({
      id: str,
      productId: str,
      batchNo: optStr,
      expiryDate: optStr,
      unitId: str,
      unitName: str,
      factor: num,
      qty: num,
      baseQty: num,
      unitCost: num,
      mrp: lineMrp,
      hsn: str,
      gstPercent: num,
      sortOrder: num,
    }),
  ),
  lots: list(docLot("openingStockLineId")),
});
const billDiscount = { type: "number", description: "bill discount in rupees, split across lines as billDiscountShare" };
const share = { type: "number", description: "this line's part of the header discountAmount" };
const itemLine = (extra: Record<string, Schema>) =>
  out({
    id: str,
    productName: str,
    sku: str,
    unitName: str,
    factor: num,
    qty: num,
    baseQty: num,
    rate: num,
    discountAmount: num,
    ...extra,
    hsn: str,
    gstPercent: num,
    ...money4,
    sortOrder: num,
  });
const purchaseBillOut = out({
  ...docHeader,
  supplierId: str,
  supplierName: str,
  discountAmount: billDiscount,
  creditToApply: num,
  ...docTotals,
  lines: list(itemLine({ productId: str, batchNo: optStr, expiryDate: optStr, unitId: str, billDiscountShare: share, mrp: lineMrp })),
  payments: list(voucherOut),
  lots: list(docLot("purchaseLineId")),
});
const saleInvoiceOut = out({
  ...docHeader,
  customerId: str,
  customerName: str,
  staffId: optStr,
  staffName: optStr,
  saleType: choice(["retail", "wholesale"]),
  discountAmount: billDiscount,
  creditToApply: num,
  ...docTotals,
  lines: list(itemLine({ productId: str, lotId: optStr, batchNo: optStr, expiryDate: optStr, billDiscountShare: share, mrp: lineMrp })),
  receipts: list(voucherOut),
});
const noteDiscount = { type: "number", description: "the source line's discount plus its bill-discount share, in proportion to qty" };
const creditNoteOut = out({
  ...docHeader,
  saleInvoiceId: str,
  saleInvoiceDocNo: optStr,
  customerId: str,
  customerName: str,
  ...docTotals,
  lines: list(itemLine({ saleLineId: str, discountAmount: noteDiscount })),
});
const debitNoteOut = out({
  ...docHeader,
  purchaseBillId: str,
  purchaseBillDocNo: optStr,
  supplierId: str,
  supplierName: str,
  ...docTotals,
  lines: list(itemLine({ purchaseLineId: str, discountAmount: noteDiscount })),
});
const printParty = out({ name: str, gstin: optStr, address: str, stateCode: optStr, stateName: optStr });
const logoFields = {
  hasLogo: flag("true when GET /companies/{companyId}/logo has an image"),
  logoUpdatedAt: nullable(text("when the logo last changed; add it to the logo URL (?v=...) so a new logo is not served from cache")),
};
const printCompany = out({ legalName: str, gstin: str, address: str, stateCode: str, stateName: str, phone: str, ...logoFields });
const companyBilling = {
  ...out({
    status: choice(["trialing", "active", "expired", "none"], "none: never subscribed or cancelled. active once any paid or granted period is running, even during a trial"),
    planCode: optStr,
    planName: optStr,
    startsAt: nullable(text("start of the period running now")),
    endsAt: nullable(text("when access ends, after any renewals already paid")),
    daysRemaining: { type: "integer", description: "0 when ended; at least 1 while running" },
    inGracePeriod: flag("ended, but still writable for the grace period"),
    readOnly: flag("true: writes to this business get 402 SUBSCRIPTION_REQUIRED (when billing is enforced)"),
  }),
  description: "Subscription state of the business",
};
const companyOut = out({
  id: str,
  role: str,
  legalName: str,
  address: str,
  stateCode: str,
  stateName: str,
  gstin: str,
  phone: str,
  retailTaxMode: taxMode,
  wholesaleTaxMode: taxMode,
  separateServiceSeries: bool,
  ...logoFields,
  updatedAt: str,
  billing: companyBilling,
});
const printOut = out({
  kind: choice(["sale_invoice", "credit_note", "purchase_bill", "debit_note"]),
  id: str,
  docNo: str,
  docDate: str,
  taxMode,
  supplyType: choice(["intra", "inter"]),
  saleType: nullable(choice(["retail", "wholesale"])),
  note: str,
  sourceDocNo: optStr,
  staffName: optStr,
  company: printCompany,
  party: printParty,
  lines: list(
    out({
      productName: str,
      sku: str,
      hsn: str,
      unitName: str,
      unitCode: str,
      qty: num,
      rate: num,
      discountAmount: num,
      billDiscountShare: { type: "number", description: "0 on credit and debit notes" },
      mrp: lineMrp,
      gstPercent: num,
      ...money4,
      batchNo: optStr,
      expiryDate: optStr,
    }),
  ),
  discountAmount: { type: "number", description: "bill discount; 0 on credit and debit notes" },
  ...docTotals,
});
const voucherPrintOut = out({
  kind: choice(["receipt", "payment"]),
  id: str,
  docNo: str,
  docDate: str,
  mode,
  amount: num,
  note: str,
  ...detailsOut,
  sourceDocNo: str,
  sourceDocDate: str,
  sourceGrandTotal: num,
  company: printCompany,
  party: printParty,
});

const responses: Record<string, Schema> = {
  "GET /companies/{companyId}/products": page(productOut),
  "GET /companies/{companyId}/stock/lots": page(lotOut),
};
const crud = (route: string, schema: Schema, postRoute = true) => {
  responses[`GET ${route}/{id}`] = schema;
  responses[`POST ${route}`] = schema;
  responses[`PATCH ${route}/{id}`] = schema;
  if (postRoute) responses[`POST ${route}/{id}/post`] = schema;
};
crud("/companies/{companyId}/products", productOut, false);
crud("/companies/{companyId}/opening-stocks", openingStockOut);
crud("/companies/{companyId}/purchase-bills", purchaseBillOut);
crud("/companies/{companyId}/sale-invoices", saleInvoiceOut);
crud("/companies/{companyId}/credit-notes", creditNoteOut);
crud("/companies/{companyId}/debit-notes", debitNoteOut);
crud("/companies/{companyId}/receipts", receiptOut);
crud("/companies/{companyId}/payments", paymentOut);
responses["GET /companies/{companyId}/receipts"] = page(receiptOut);
responses["GET /companies/{companyId}/payments"] = page(paymentOut);
for (const doc of ["sale-invoices", "credit-notes", "purchase-bills", "debit-notes"]) {
  responses[`GET /companies/{companyId}/${doc}/{id}/print`] = printOut;
}
responses["GET /companies/{companyId}/receipts/{id}/print"] = voucherPrintOut;
responses["GET /companies/{companyId}/payments/{id}/print"] = voucherPrintOut;
responses["GET /companies"] = list(companyOut);
for (const key of [
  "GET /companies/{companyId}",
  "POST /companies",
  "PATCH /companies/{companyId}",
  "PUT /companies/{companyId}/logo",
  "DELETE /companies/{companyId}/logo",
]) {
  responses[key] = companyOut;
}

const party4 = out({ legalName: str, gstin: str, stateCode: str, stateName: str, address: str });
const orderOut = out({
  id: str,
  companyId: str,
  status: choice(["created", "paid", "failed", "refunded", "cancelled"], "failed only when the gateway would not create the order; a declined payment leaves it created and payable"),
  paymentMethod: choice(["razorpay", "manual", "free_coupon"]),
  planId: str,
  planCode: str,
  planName: str,
  currency: choice(["INR"]),
  baseAmountPaise: num,
  seasonalOfferId: optStr,
  seasonalOfferName: optStr,
  seasonalDiscountPaise: num,
  couponOfferId: optStr,
  couponCode: optStr,
  couponDiscountPaise: num,
  taxableAmountPaise: num,
  taxPercent: num,
  supplyType: choice(["intra", "inter"]),
  cgstPaise: num,
  sgstPaise: num,
  igstPaise: num,
  totalAmountPaise: num,
  durationDays: nullable({ type: "integer", description: "set on a manual activation with custom days" }),
  invoiceNo: nullable(text("MRB/2026-27/0001; null for a free (0 rupee) order")),
  invoiceDate: optStr,
  periodStartsAt: optStr,
  periodEndsAt: optStr,
  buyer: party4,
  seller: party4,
  sacCode: str,
  razorpayOrderId: optStr,
  razorpayPaymentId: optStr,
  manualReference: str,
  note: str,
  paidAt: optStr,
  createdAt: str,
});
const appliedOffer = nullable(
  out({ id: str, kind: str, name: str, code: optStr, discountType: str, discountPercent: optNum, discountAmountPaise: optNum, maxDiscountPaise: optNum }),
);
const quoteOut = out({
  planId: str,
  planCode: str,
  planName: str,
  planPriceId: str,
  intervalUnit: choice(["day", "month", "year"]),
  intervalCount: num,
  baseAmountPaise: num,
  seasonalOffer: appliedOffer,
  seasonalDiscountPaise: num,
  couponOffer: { ...appliedOffer, description: "null when no code was sent, or when a non-stackable coupon saves less than the seasonal offer (see notice)" },
  couponDiscountPaise: num,
  taxableAmountPaise: num,
  taxPercent: num,
  supplyType: choice(["intra", "inter"], "intra when the business is in the platform's state: CGST + SGST; otherwise IGST"),
  cgstPaise: num,
  sgstPaise: num,
  igstPaise: num,
  totalTaxPaise: num,
  totalAmountPaise: num,
  notice: optStr,
  amounts: {
    ...out(Object.fromEntries(["base", "seasonalDiscount", "couponDiscount", "taxable", "cgst", "sgst", "igst", "totalTax", "total"].map((key) => [key, num]))),
    description: "the same amounts in rupees, for display",
  },
});
const offerOut = out({
  id: str,
  kind: choice(["seasonal", "coupon"]),
  name: str,
  code: optStr,
  description: str,
  discountType: choice(["percent", "flat"]),
  discountPercent: optNum,
  discountAmountPaise: optNum,
  maxDiscountPaise: optNum,
  planId: optStr,
  startsAt: optStr,
  endsAt: optStr,
  maxRedemptions: optNum,
  maxPerCompany: num,
  firstPurchaseOnly: bool,
  stackableWithSeasonal: bool,
  isActive: bool,
  redemptionCount: num,
  lifecycleStatus: choice(["active", "scheduled", "expired", "exhausted", "disabled"]),
  createdAt: str,
  updatedAt: str,
});
const settingsOut = out({
  trialEnabled: bool,
  trialDays: num,
  gracePeriodDays: num,
  sacCode: str,
  sellerLegalName: str,
  sellerGstin: str,
  sellerStateCode: str,
  sellerStateName: str,
  sellerAddress: str,
  updatedAt: str,
  defaultPlan: out({ planId: str, planCode: str, planName: str, planDescription: str, priceId: str, amountPaise: num, intervalUnit: str, intervalCount: num, taxPercent: num }),
});
const orderAndBilling = out({ order: orderOut, billing: companyBilling });
responses["GET /companies/{companyId}/billing/status"] = out({
  billing: companyBilling,
  plan: out({ id: str, code: str, name: str, description: str, amountPaise: num, taxPercent: num, intervalUnit: str, intervalCount: num }),
  quote: { ...quoteOut, description: "price today with any seasonal offer and no coupon" },
  onlinePaymentEnabled: flag("false when Razorpay keys or the platform's seller GST details are not set"),
  orders: { ...list(orderOut), description: "latest 20 orders" },
});
responses["POST /companies/{companyId}/billing/quote"] = quoteOut;
responses["POST /companies/{companyId}/billing/checkout"] = {
  oneOf: [
    out({ mode: choice(["free_activated"]), order: orderOut, billing: companyBilling }),
    out({
      mode: choice(["razorpay"]),
      orderId: str,
      razorpayOrderId: str,
      keyId: str,
      amountPaise: num,
      currency: choice(["INR"]),
      prefill: out({ name: str, email: str, contact: str }),
      companyName: str,
      description: str,
    }),
  ],
};
responses["POST /companies/{companyId}/billing/verify"] = orderAndBilling;
responses["POST /webhooks/razorpay"] = out({ received: bool, duplicate: bool });
responses["GET /public/pricing"] = out({
  currency: choice(["INR"]),
  trialEnabled: bool,
  trialDays: num,
  plans: list(
    out({
      code: str,
      name: str,
      description: str,
      isDefault: bool,
      amountPaise: { type: "integer", description: "Price before GST, in paise" },
      taxPercent: num,
      intervalUnit: choice(["day", "month", "year"]),
      intervalCount: num,
    }),
  ),
});
responses["GET /admin/billing/settings"] = settingsOut;
responses["PATCH /admin/billing/settings"] = settingsOut;
responses["GET /admin/billing/offers"] = list(offerOut);
responses["POST /admin/billing/offers"] = offerOut;
responses["PATCH /admin/billing/offers/{offerId}"] = offerOut;
responses["GET /admin/billing/companies"] = page(
  out({
    id: str,
    legalName: str,
    gstin: str,
    stateCode: str,
    owner: nullable(out({ id: str, email: str, fullName: str })),
    paidOrders: num,
    billing: companyBilling,
  }),
);
responses["POST /admin/billing/companies/{companyId}/activate"] = orderAndBilling;
responses["POST /admin/billing/companies/{companyId}/cancel"] = out({ cancelled: { type: "integer", description: "periods cancelled" }, billing: companyBilling });
responses["GET /admin/billing/orders"] = page(orderOut);

const notes: Record<string, string> = {
  "GET /companies/{companyId}/billing/status": "Any member. Works while the business is read-only.",
  "POST /companies/{companyId}/billing/quote": "Owner only. Prices the plan with the best seasonal offer and an optional coupon. A bad coupon gives 400 with the reason.",
  "POST /companies/{companyId}/billing/checkout":
    "Owner only. A 0 rupee total (100% coupon) activates at once: mode free_activated, no invoice. Otherwise creates a Razorpay order: open Razorpay Checkout with keyId, razorpayOrderId and amountPaise, then send the success handler's fields to verify. 503 when Razorpay is not configured; 400 until the platform's seller GST details are set.",
  "POST /companies/{companyId}/billing/verify":
    "Owner only. Checks the Checkout signature and activates; a new period starts when the current one ends. Safe to repeat, and safe if the webhook got there first.",
  "GET /companies/{companyId}/billing/orders/{orderId}/invoice.pdf": "Any member. The GST tax invoice of a paid order; 404 for a free order, which has no invoice.",
  "POST /webhooks/razorpay":
    "Called by Razorpay, not the client. Needs the X-Razorpay-Signature of the raw body. Handles payment.captured and order.paid (activate when the amount matches), payment.failed (noted; the order stays payable) and refund.processed (order marked refunded; the period is left alone). Repeated event ids are ignored.",
  "GET /public/pricing":
    "No sign-in. For the landing site: the trial settings and every active plan with its current price, in sort order. Any origin may read it (CORS *, no cookies); cached for 5 minutes. No offers or coupons.",
  "PATCH /admin/billing/settings": "Platform admin only.",
  "POST /admin/billing/companies/{companyId}/activate":
    "Platform admin only. Send amountPaidPaise (GST-inclusive, gets an MRB invoice) or waivePayment true (complimentary, no invoice). The period starts when the current one ends.",
  "POST /admin/billing/companies/{companyId}/cancel": "Platform admin only. Cancels the running period and any renewals after it; the business is read-only at once.",
  "GET /admin/billing/orders/{orderId}/invoice.pdf": "Platform admin only. The GST tax invoice of any paid order.",
};

const reportOut = (report: string, filters: Record<string, Schema>, summary: Record<string, Schema>, row: Record<string, Schema>): Schema =>
  out({
    meta: out({
      report: choice([report]),
      generatedAt: str,
      company: out({ legalName: str, gstin: str, address: str, stateCode: str, stateName: str, phone: str }),
      filters: out(filters),
    }),
    summary: { ...out(summary), description: "totals over every matching row, not just this page" },
    items: list(out(row)),
    total: num,
    limit: num,
    offset: num,
  });
const numbers = (keys: string[]) => Object.fromEntries(keys.map((key) => [key, num]));
const documentRow = {
  id: str,
  docDate: str,
  docNo: str,
  taxMode,
  supplyType: choice(["intra", "inter"]),
  ...numbers(["discountAmount", "taxableTotal", "cgstTotal", "sgstTotal", "igstTotal", "totalTax", "roundOff", "grandTotal"]),
  paidAmount: { type: "number", description: "posted payments plus credit applied to this document" },
};
const documentSummary = numbers(["discountTotal", "taxableTotal", "cgstTotal", "sgstTotal", "igstTotal", "totalTax", "roundOffTotal", "grandTotal", "paidTotal", "dueTotal"]);
const paymentStatus = choice(["all", "paid", "due"]);
const unappliedCreditTotal = (party: string) =>
  nullable({ type: "number", description: `the ${party}'s unapplied credit across all dates, as on its balance; null unless ${party}Id is given` });
responses["GET /companies/{companyId}/reports/sales"] = reportOut(
  "sales",
  { fromDate: str, toDate: str, saleType: optStr, supplyType: optStr, customerId: optStr, customerName: optStr, staffId: optStr, staffName: optStr, paymentStatus },
  { ...numbers(["invoiceCount", "retailCount", "wholesaleCount", "creditNoteTotal"]), ...documentSummary, unappliedCreditTotal: unappliedCreditTotal("customer") },
  {
    ...documentRow,
    customerId: str,
    customerName: str,
    customerGstin: optStr,
    staffName: optStr,
    saleType: choice(["retail", "wholesale"]),
    creditNoteAmount: { type: "number", description: "posted credit notes on this invoice" },
    dueAmount: { type: "number", description: "grandTotal - paidAmount - creditNoteAmount, never below 0" },
  },
);
(responses["GET /companies/{companyId}/reports/sales"].properties as Record<string, Schema>).paymentBreakdown = {
  ...out({
    byMode: list(out({ mode, receiptCount: num, amount: num })),
    receiptsTotal: { type: "number", description: "sum of byMode amounts" },
    creditAppliedCount: num,
    creditAppliedAmount: { type: "number", description: "earlier credit applied to these invoices" },
    totalSettled: { type: "number", description: "receiptsTotal + creditAppliedAmount; equals summary.paidTotal" },
  }),
  description:
    "Payments against these invoices: posted receipts on every matching invoice (whatever the receipt date) by mode, always cash, upi, card, bank in that order, plus applied credit. Sales report only",
};
responses["GET /companies/{companyId}/reports/purchases"] = reportOut(
  "purchases",
  { fromDate: str, toDate: str, supplyType: optStr, supplierId: optStr, supplierName: optStr, paymentStatus },
  { ...numbers(["billCount", "debitNoteTotal"]), ...documentSummary, unappliedCreditTotal: unappliedCreditTotal("supplier") },
  {
    ...documentRow,
    supplierId: str,
    supplierName: str,
    supplierGstin: optStr,
    debitNoteAmount: { type: "number", description: "posted debit notes on this bill" },
    dueAmount: { type: "number", description: "grandTotal - paidAmount - debitNoteAmount, never below 0" },
  },
);
responses["GET /companies/{companyId}/reports/stock"] = reportOut(
  "stock",
  { asOfDate: str, search: optStr, stockStatus: choice(["in_stock", "zero_stock", "all"]), gstPercent: optNum, isActive: choice(["true", "false", "all"]) },
  numbers([
    "productCount",
    "inStockProductCount",
    "zeroStockProductCount",
    "totalQtyOnHand",
    "totalSellableQty",
    "totalExpiredQty",
    "totalStockValueAtCost",
    "totalSellableValueAtCost",
    "totalExpiredValueAtCost",
  ]),
  {
    productId: str,
    sku: str,
    productName: str,
    hsn: str,
    gstPercent: num,
    unitCode: str,
    unitName: str,
    isActive: bool,
    activeLotCount: num,
    qtyOnHand: { type: "number", description: "in the product base unit" },
    sellableQty: { type: "number", description: "lots with no expiry or expiring on or after asOfDate" },
    expiredQty: { type: "number", description: "lots that expired before asOfDate" },
    avgUnitCost: { type: "number", description: "stockValueAtCost / qtyOnHand, 2 decimals; 0 with no stock" },
    ...numbers(["stockValueAtCost", "sellableValueAtCost", "expiredValueAtCost"]),
    nextLotMrp: nullable({ type: "number", description: "MRP per base unit, 4 decimals, of the lot a sale would pick next; null with none" }),
  },
);
responses["GET /companies/{companyId}/reports/expiry"] = reportOut(
  "expiry",
  { asOfDate: str, withinDays: num, status: choice(["expired", "expiring_soon", "at_risk", "valid", "all"]), search: optStr },
  numbers([
    "lotCount",
    "expiredLotCount",
    "expiringSoonLotCount",
    "validLotCount",
    "totalQty",
    "expiredQty",
    "expiringSoonQty",
    "totalValueAtCost",
    "expiredValueAtCost",
    "expiringSoonValueAtCost",
  ]),
  {
    lotId: str,
    productId: str,
    sku: str,
    productName: str,
    batchNo: optStr,
    expiryDate: str,
    daysToExpiry: { type: "number", description: "negative when expired, 0 when it expires on asOfDate" },
    expiryStatus: choice(["expired", "expiring_soon", "valid"]),
    qtyOnHand: { type: "number", description: "in the product base unit" },
    unitCode: str,
    unitName: str,
    unitCost: num,
    mrp: lotMrp,
    valueAtCost: num,
    sourceType: choice(["purchase_bill", "opening_stock"]),
    sourceId: str,
    sourceDocNo: optStr,
    sourceDocDate: optStr,
  },
);

const exportFile =
  "Downloads every matching row (up to 10,000; more gives 400) as an attachment named <report>-<dates>.<format>. Takes the same filters as the JSON report, without limit and offset.";
const logoUpload =
  "Owner only. The body is the image file itself (not form data), sent with Content-Type image/png or image/jpeg. PNG or JPEG, up to 512 KB and 2048 by 2048 pixels; the file contents are checked, not just the header. Replaces any earlier logo; returns the company.";
const logoDownload =
  "Any member. Returns the image with an ETag; send it back as If-None-Match to get 304 when unchanged. Fetch it with credentials (the session cookie), for example into a blob URL.";
const fileTypes = {
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  pdf: "application/pdf",
};

type Query = { name: string; description: string; type?: "string" | "integer" | "boolean" };

const paging: Query[] = [
  { name: "limit", description: "1 to 100", type: "integer" },
  { name: "offset", description: "rows to skip", type: "integer" },
];
const search: Query = { name: "search", description: "text search" };
const status: Query = { name: "status", description: "draft or posted" };
const asOfDate: Query = { name: "asOfDate", description: "YYYY-MM-DD, default today (IST); the day expiry is judged on" };
const expiringWithinDays: Query = { name: "expiringWithinDays", description: "1 to 365, default 30; a lot expiring within this many days of asOfDate is expiring soon", type: "integer" };
const dateRange: Query[] = [
  { name: "fromDate", description: "YYYY-MM-DD, document date on or after" },
  { name: "toDate", description: "YYYY-MM-DD, document date on or before" },
];

const queries: Record<string, Query[]> = {
  "/companies/{companyId}/units": [
    { name: "baseUnitId", description: "a base unit id; returns that unit and the units derived from it" },
    { name: "isActive", description: "true or false", type: "boolean" },
  ],
  "/companies/{companyId}/products": [
    { name: "search", description: "name, SKU, or HSN" },
    { name: "type", description: "physical or service" },
    { name: "gstPercent", description: "0, 5, 12, 18, or 28", type: "integer" },
    { name: "isActive", description: "true or false", type: "boolean" },
    { name: "trackBatch", description: "true or false", type: "boolean" },
    { name: "trackExpiry", description: "true or false", type: "boolean" },
    asOfDate,
    expiringWithinDays,
    ...paging,
  ],
  "/companies/{companyId}/products/{id}": [asOfDate, expiringWithinDays],
  "/companies/{companyId}/customers": [search, { name: "isCash", description: "true for the walk-in Cash customer", type: "boolean" }, { name: "isActive", description: "true or false", type: "boolean" }, ...paging],
  "/companies/{companyId}/suppliers": [search, { name: "isActive", description: "true or false", type: "boolean" }, ...paging],
  "/companies/{companyId}/opening-stocks": [status, ...paging],
  "/companies/{companyId}/purchase-bills": [
    status,
    { name: "supplierId", description: "supplier id" },
    { name: "search", description: "document number or supplier name" },
    ...dateRange,
    ...paging,
  ],
  "/companies/{companyId}/payments": [status, { name: "purchaseBillId", description: "purchase bill id" }, ...paging],
  "/companies/{companyId}/debit-notes": [status, { name: "purchaseBillId", description: "purchase bill id" }, ...paging],
  "/companies/{companyId}/staff": [search, { name: "isActive", description: "true or false", type: "boolean" }, ...paging],
  "/companies/{companyId}/sale-invoices": [
    status,
    { name: "customerId", description: "customer id" },
    { name: "staffId", description: "staff id" },
    { name: "saleType", description: "retail or wholesale" },
    { name: "search", description: "document number or customer name" },
    ...dateRange,
    ...paging,
  ],
  "/companies/{companyId}/receipts": [status, { name: "saleInvoiceId", description: "sale invoice id" }, ...paging],
  "/companies/{companyId}/credit-notes": [status, { name: "saleInvoiceId", description: "sale invoice id" }, ...paging],
  "/companies/{companyId}/stock": [
    search,
    { name: "isActive", description: "true or false", type: "boolean" },
    { name: "inStock", description: "true or false", type: "boolean" },
    ...paging,
  ],
  "/companies/{companyId}/stock/lots": [
    { name: "productId", description: "product id" },
    { name: "search", description: "product name, SKU, or batch" },
    { name: "sellableOn", description: "YYYY-MM-DD; only lots with stock that have not expired on that date" },
    { name: "inStock", description: "true or false", type: "boolean" },
    { name: "expiryStatus", description: "expired, expiring_soon, or valid (no expiry or later than the window)" },
    asOfDate,
    expiringWithinDays,
    ...paging,
  ],
  "/companies/{companyId}/customer-balances": [search, { name: "nonZero", description: "true to hide settled parties", type: "boolean" }, ...paging],
  "/companies/{companyId}/customer-balances/{customerId}": [
    { name: "asOfDate", description: "YYYY-MM-DD, default today (IST); the day sameDayCreditAvailable is for (Cash customer only)" },
  ],
  "/companies/{companyId}/dashboard": [
    { name: "period", description: "today, 7d (7 days ending asOfDate), or month (1st of the month to asOfDate); default today" },
    { name: "chartDays", description: "7 to 30, default 14; days in the sales and receipts series ending asOfDate", type: "integer" },
    asOfDate,
    expiringWithinDays,
  ],
  "/companies/{companyId}/document-series": [{ name: "fy", description: "financial year like 2026-27; default the current one" }],
  "/companies/{companyId}/supplier-balances": [search, { name: "nonZero", description: "true to hide settled parties", type: "boolean" }, ...paging],
  "/admin/billing/companies": [
    { name: "q", description: "business name, GSTIN, or owner email" },
    { name: "status", description: "all (default), trialing, active, expired, or none" },
    ...paging,
  ],
  "/admin/billing/orders": [
    { name: "status", description: "created, paid, failed, refunded, or cancelled" },
    { name: "paymentMethod", description: "razorpay, manual, or free_coupon" },
    { name: "companyId", description: "company id" },
    { name: "q", description: "invoice number, buyer name or GSTIN, Razorpay order or payment id, or manual reference" },
    ...paging,
  ],
};

const reportPeriod: Query[] = [
  { name: "fromDate", description: "YYYY-MM-DD, default the 1st of toDate's month" },
  { name: "toDate", description: "YYYY-MM-DD, default today (IST)" },
];
const reportPaymentStatus: Query = { name: "paymentStatus", description: "all (default), paid (nothing due), or due" };
const reportQueries: Record<string, Query[]> = {
  sales: [
    ...reportPeriod,
    { name: "saleType", description: "retail or wholesale" },
    { name: "supplyType", description: "intra or inter" },
    { name: "customerId", description: "customer id of this shop" },
    { name: "staffId", description: "staff id of this shop" },
    reportPaymentStatus,
  ],
  purchases: [...reportPeriod, { name: "supplyType", description: "intra or inter" }, { name: "supplierId", description: "supplier id of this shop" }, reportPaymentStatus],
  stock: [
    { name: "asOfDate", description: "YYYY-MM-DD, default today (IST); lots expiring before it count as expired. Quantities are current stock" },
    { name: "search", description: "product name, SKU, or HSN" },
    { name: "stockStatus", description: "in_stock (default), zero_stock, or all" },
    { name: "gstPercent", description: "0, 5, 12, 18, or 28", type: "integer" },
    { name: "isActive", description: "true (default), false, or all" },
  ],
  expiry: [
    asOfDate,
    { name: "withinDays", description: "1 to 365, default 30; a lot expiring within this many days of asOfDate is expiring soon", type: "integer" },
    { name: "status", description: "at_risk (default: expired and expiring soon), expired, expiring_soon, valid, or all" },
    { name: "search", description: "product name, SKU, or batch" },
  ],
};
for (const [report, list] of Object.entries(reportQueries)) {
  queries[`/companies/{companyId}/reports/${report}`] = [...list, ...paging];
  queries[`/companies/{companyId}/reports/${report}/export`] = [{ name: "format", description: "xlsx or pdf (required)" }, ...list];
}

export function setupSwagger(app: INestApplication, basePath: string, accessCookie: string): void {
  const prefix = `/${basePath}/api`;
  const config = new DocumentBuilder()
    .setTitle("mRetail API")
    .setVersion(APP_VERSION)
    .setDescription(
      [
        "Log in through the Auth UI, copy the value of the `" + accessCookie + "` cookie from the browser,",
        "then press **Authorize** and paste it. Try-it-out stores it as a cookie on this origin.",
        "Most routes are under a shop: create one with `POST /companies` and use its id as `companyId`.",
        "Every save is a draft; `POST .../{id}/post` posts it and assigns the document number.",
      ].join(" "),
    )
    .addCookieAuth(accessCookie, { type: "apiKey", in: "cookie", name: accessCookie }, "session")
    .addTag("admin billing", `A browser console for these routes is at /${basePath}/api/admin/console.`)
    .build();
  const document = SwaggerModule.createDocument(app, config);
  for (const path of Object.keys(document.paths)) {
    if (path.includes("/admin/console")) delete document.paths[path];
  }
  describe(document, prefix);

  SwaggerModule.setup(`${prefix}/docs`, app, document, {
    customSiteTitle: "mRetail API",
    swaggerOptions: {
      persistAuthorization: true,
      requestInterceptor: cookieInterceptor(accessCookie),
    },
  });
}

function describe(document: OpenAPIObject, prefix: string): void {
  for (const [path, item] of Object.entries(document.paths)) {
    const route = path.startsWith(prefix) ? path.slice(prefix.length) : path;
    for (const method of ["get", "post", "put", "patch", "delete"] as const) {
      const operation = item[method];
      if (!operation) continue;
      operation.tags = [tagOf(route)];
      operation.parameters = (operation.parameters ?? []).filter((parameter) => !("in" in parameter) || parameter.in === "path");
      for (const query of method === "get" ? (queries[route] ?? []) : []) {
        operation.parameters.push({ name: query.name, in: "query", required: false, description: query.description, schema: { type: query.type ?? "string" } });
      }
      const note = notes[`${method.toUpperCase()} ${route}`];
      if (note) operation.description = note;
      if (route === "/health" || route === "/webhooks/razorpay" || route === "/public/pricing") {
        operation.security = [];
      } else {
        operation.security = [{ session: [] }];
      }
      const key = `${method.toUpperCase()} ${route}`;
      const example = bodies[key];
      if (example !== undefined) {
        operation.requestBody = { required: true, content: { "application/json": { schema: schemas[key] ?? { type: "object" }, example } } };
      } else if (method === "post") {
        delete operation.requestBody;
      }
      const response = responses[key];
      if (route === "/companies/{companyId}/logo") {
        const binary = { schema: { type: "string", format: "binary" } };
        const logoTypes = { "image/png": binary, "image/jpeg": binary };
        if (method === "put") {
          operation.description = logoUpload;
          operation.requestBody = { required: true, content: logoTypes };
        } else if (method === "get") {
          operation.description = logoDownload;
          operation.responses = {
            200: { description: "The logo image", content: logoTypes },
            304: { description: "Not modified (If-None-Match matched the ETag)" },
            404: { description: "Company has no logo" },
          };
          continue;
        } else {
          operation.description = "Owner only. Removes the logo; returns the company.";
        }
      }
      if (route.endsWith("/export")) {
        operation.description = exportFile;
        const binary = { schema: { type: "string", format: "binary" } };
        operation.responses = { 200: { description: "The report file", content: { [fileTypes.xlsx]: binary, [fileTypes.pdf]: binary } } };
      } else if (route.endsWith("/invoice.pdf")) {
        operation.responses = {
          200: { description: "The invoice, as an attachment mRetail-Invoice-MRB-2026-27-0001.pdf", content: { [fileTypes.pdf]: { schema: { type: "string", format: "binary" } } } },
          404: { description: "Invoice not found" },
        };
      } else if (response) {
        const code = Object.keys(operation.responses ?? {}).find((status) => status.startsWith("2")) ?? (method === "post" ? "201" : "200");
        operation.responses = { ...operation.responses, [code]: { description: "OK", content: { "application/json": { schema: response } } } };
      }
    }
  }
}

function tagOf(route: string): string {
  const parts = route.split("/").filter(Boolean);
  if (parts[0] === "companies" && parts.length >= 3) return parts[2] === "logo" ? "companies" : parts[2];
  if (parts[0] === "companies") return "companies";
  if (parts[0] === "admin") return "admin billing";
  if (parts[0] === "webhooks") return "webhooks";
  if (parts[0] === "public") return "public";
  return "session";
}

function cookieInterceptor(accessCookie: string): (request: unknown) => unknown {
  return new Function(
    "request",
    `const value = window.ui && window.ui.getState().getIn(["auth", "authorized", "session", "value"]);
    if (value) document.cookie = ${JSON.stringify(accessCookie)} + "=" + value + "; path=/; SameSite=Lax";
    return request;`,
  ) as (request: unknown) => unknown;
}
