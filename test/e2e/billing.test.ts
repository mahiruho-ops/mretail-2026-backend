import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { after, test } from "node:test";
import pg from "pg";
import { API_URL, adminUser, createShop, expectError, expectStatus, gstin, newUser, type Client, type Shop } from "./helpers.ts";

const databaseUrl = process.env.TEST_DATABASE_URL;
const keySecret = process.env.RAZORPAY_KEY_SECRET;
const webhookSecret = process.env.RAZORPAY_WEBHOOK_SECRET;
const fakeRazorpay = process.env.FAKE_RAZORPAY_URL;
if (!databaseUrl || !keySecret || !webhookSecret || !fakeRazorpay) throw new Error("run the suite with npm run test:e2e");

const admin = adminUser();
const YEAR_DAYS = [365, 366];
const DAY_MS = 86_400_000;

after(async () => {
  await admin.patch("/admin/billing/settings", { trialEnabled: true, trialDays: 14, gracePeriodDays: 0 });
  const offers = expectStatus(await admin.get("/admin/billing/offers"), 200) as Array<{ id: string; isActive: boolean }>;
  for (const offer of offers.filter((item) => item.isActive)) await admin.patch(`/admin/billing/offers/${offer.id}`, { isActive: false });
});

async function billingOf(user: Client, shop: Shop) {
  return expectStatus(await user.get(shop.path), 200).billing;
}

async function unsubscribedShop(stateCode = "27"): Promise<{ owner: Client; shop: Shop }> {
  const owner = newUser();
  await admin.patch("/admin/billing/settings", { trialEnabled: false });
  const shop = await createShop(owner, stateCode, {}, false);
  await admin.patch("/admin/billing/settings", { trialEnabled: true });
  return { owner, shop };
}

async function product(user: Client, shop: Shop) {
  const tag = randomUUID().slice(0, 6);
  return user.post(`${shop.path}/products`, { type: "physical", name: `Item ${tag}`, sku: `SKU-${tag}`, unitId: shop.piece, hsn: "3004", gstPercent: 12 });
}

async function offer(body: Record<string, unknown>) {
  return expectStatus(await admin.post("/admin/billing/offers", body), 201);
}

function checkoutSignature(razorpayOrderId: string, paymentId: string): string {
  return createHmac("sha256", keySecret!).update(`${razorpayOrderId}|${paymentId}`).digest("hex");
}

async function webhook(event: unknown, eventId = randomUUID(), secret = webhookSecret!) {
  const body = JSON.stringify(event);
  const response = await fetch(`${API_URL}/webhooks/razorpay`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-razorpay-signature": createHmac("sha256", secret).update(body).digest("hex"),
      "x-razorpay-event-id": eventId,
    },
    body,
  });
  return { status: response.status, body: await response.json() };
}

function captured(razorpayOrderId: string, paymentId: string, amount: number) {
  return { event: "payment.captured", payload: { payment: { entity: { id: paymentId, order_id: razorpayOrderId, amount, currency: "INR", status: "captured" } } } };
}

function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(to) - Date.parse(from)) / DAY_MS);
}

test("trial: the first business per user gets it, the setting controls it, and later businesses start read-only", async () => {
  expectError(await newUser().get("/admin/billing/settings"), 403, /Platform admin access required/);
  expectStatus(await admin.patch("/admin/billing/settings", { trialEnabled: true, trialDays: 14 }), 200);

  const owner = newUser();
  const first = await createShop(owner, "27", {}, false);
  const firstBilling = await billingOf(owner, first);
  assert.equal(firstBilling.status, "trialing");
  assert.equal(firstBilling.daysRemaining, 14);
  assert.equal(firstBilling.readOnly, false);
  assert.equal(firstBilling.planCode, "annual_standard");
  expectStatus(await product(owner, first), 201);

  const second = await createShop(owner, "27", {}, false);
  const secondBilling = await billingOf(owner, second);
  assert.equal(secondBilling.status, "none");
  assert.equal(secondBilling.readOnly, true);
  const listed = expectStatus(await owner.get("/companies"), 200) as Array<{ id: string; billing: { status: string } }>;
  assert.equal(listed.find((company) => company.id === second.id)!.billing.status, "none");

  expectStatus(await admin.patch("/admin/billing/settings", { trialEnabled: false }), 200);
  const noTrialOwner = newUser();
  const noTrial = await createShop(noTrialOwner, "27", {}, false);
  assert.equal((await billingOf(noTrialOwner, noTrial)).status, "none");
  expectStatus(await admin.patch("/admin/billing/settings", { trialEnabled: true, trialDays: 7 }), 200);
  const sevenOwner = newUser();
  const seven = await createShop(sevenOwner, "27", {}, false);
  const sevenBilling = await billingOf(sevenOwner, seven);
  assert.equal(sevenBilling.status, "trialing");
  assert.equal(sevenBilling.daysRemaining, 7);
  expectStatus(await admin.patch("/admin/billing/settings", { trialDays: 14 }), 200);

  expectError(await admin.patch("/admin/billing/settings", { trialDays: 0 }), 400, /trialDays must be an integer from 1 to 365/);
});

test("paywall: a read-only business can be viewed, edited and billed, but not written to", async () => {
  const { owner, shop } = await unsubscribedShop();
  for (const path of ["/products", "/sale-invoices", "/reports/sales", "/billing/status", ""]) {
    expectStatus(await owner.get(`${shop.path}${path}`), 200);
  }
  expectStatus(await owner.patch(shop.path, { phone: "9800000001" }), 200);

  for (const res of [
    await product(owner, shop),
    await owner.post(`${shop.path}/sale-invoices`, {}),
    await owner.post(`${shop.path}/purchase-bills`, {}),
    await owner.del(`${shop.path}/logo`),
  ]) {
    expectError(res, 402, /SUBSCRIPTION_REQUIRED/);
    assert.equal(res.body.billingStatus, "none");
    assert.equal(res.body.endsAt, null);
  }
  expectError(await product(newUser(), shop), 404, /Company not found/);
});

test("paywall: an ended subscription is read-only after the grace period and writable within it", async () => {
  const { owner, shop } = await unsubscribedShop();
  const db = new pg.Client({ connectionString: databaseUrl });
  await db.connect();
  try {
    await db.query(
      `INSERT INTO company_subscriptions (company_id, plan_id, status, source, starts_at, ends_at)
       SELECT $1, id, 'active', 'manual_admin', now() - interval '30 days', now() - interval '1 day' FROM billing_plans WHERE is_default`,
      [shop.id],
    );
  } finally {
    await db.end();
  }
  const expired = await billingOf(owner, shop);
  assert.equal(expired.status, "expired");
  assert.equal(expired.readOnly, true);
  const refused = await product(owner, shop);
  expectError(refused, 402, /has ended/);
  assert.equal(refused.body.billingStatus, "expired");
  assert.ok(refused.body.endsAt);

  expectStatus(await admin.patch("/admin/billing/settings", { gracePeriodDays: 3 }), 200);
  const grace = await billingOf(owner, shop);
  assert.equal(grace.inGracePeriod, true);
  assert.equal(grace.readOnly, false);
  expectStatus(await product(owner, shop), 201);
  expectStatus(await admin.patch("/admin/billing/settings", { gracePeriodDays: 0 }), 200);
});

test("quote: GST at 18%, seasonal and coupon discounts, stacking, and coupon refusals", async () => {
  const { owner, shop } = await unsubscribedShop("27");
  const plain = expectStatus(await owner.post(`${shop.path}/billing/quote`, {}), 200);
  assert.equal(plain.baseAmountPaise, 1200000);
  assert.equal(plain.supplyType, "inter");
  assert.deepEqual([plain.cgstPaise, plain.sgstPaise, plain.igstPaise, plain.totalAmountPaise], [0, 0, 216000, 1416000]);
  assert.equal(plain.amounts.total, 14160);

  const local = await unsubscribedShop("19");
  const intra = expectStatus(await local.owner.post(`${local.shop.path}/billing/quote`, {}), 200);
  assert.deepEqual([intra.supplyType, intra.cgstPaise, intra.sgstPaise, intra.igstPaise], ["intra", 108000, 108000, 0]);

  const seasonal = await offer({ kind: "seasonal", name: "Winter 10%", discountType: "percent", discountPercent: 10 });
  assert.equal(seasonal.lifecycleStatus, "active");
  const withSeasonal = expectStatus(await owner.post(`${shop.path}/billing/quote`, {}), 200);
  assert.equal(withSeasonal.seasonalOffer.id, seasonal.id);
  assert.deepEqual([withSeasonal.seasonalDiscountPaise, withSeasonal.taxableAmountPaise, withSeasonal.totalTaxPaise, withSeasonal.totalAmountPaise], [120000, 1080000, 194400, 1274400]);

  const tag = randomUUID().slice(0, 6).toUpperCase();
  await offer({ kind: "coupon", name: "Flat 2500", code: `big${tag}`, discountType: "flat", discountAmountPaise: 250000 });
  const big = expectStatus(await owner.post(`${shop.path}/billing/quote`, { couponCode: ` big${tag} ` }), 200);
  assert.equal(big.couponOffer.code, `BIG${tag}`);
  assert.deepEqual([big.seasonalOffer, big.seasonalDiscountPaise, big.couponDiscountPaise, big.taxableAmountPaise], [null, 0, 250000, 950000]);

  await offer({ kind: "coupon", name: "Flat 500", code: `SMALL${tag}`, discountType: "flat", discountAmountPaise: 50000 });
  const small = expectStatus(await owner.post(`${shop.path}/billing/quote`, { couponCode: `SMALL${tag}` }), 200);
  assert.equal(small.couponOffer, null);
  assert.equal(small.seasonalDiscountPaise, 120000);
  assert.match(small.notice, /Seasonal offer saves more \(₹1,200\) than coupon SMALL\w+ \(₹500\)/);

  await offer({ kind: "coupon", name: "Stack 10", code: `STACK${tag}`, discountType: "percent", discountPercent: 10, stackableWithSeasonal: true });
  const stacked = expectStatus(await owner.post(`${shop.path}/billing/quote`, { couponCode: `STACK${tag}` }), 200);
  assert.deepEqual([stacked.seasonalDiscountPaise, stacked.couponDiscountPaise, stacked.taxableAmountPaise], [120000, 108000, 972000]);

  await offer({ kind: "coupon", name: "Old", code: `OLD${tag}`, discountType: "flat", discountAmountPaise: 100, startsAt: "2026-01-01T00:00:00+05:30", endsAt: "2026-02-01T00:00:00+05:30" });
  await offer({ kind: "coupon", name: "Later", code: `LATER${tag}`, discountType: "flat", discountAmountPaise: 100, startsAt: "2099-01-01T00:00:00+05:30" });
  await offer({ kind: "coupon", name: "Off", code: `OFF${tag}`, discountType: "flat", discountAmountPaise: 100, isActive: false });
  for (const [code, message] of [
    ["NOPE", /Invalid coupon code/],
    [`OLD${tag}`, /This coupon has expired/],
    [`LATER${tag}`, /This coupon has not started yet/],
    [`OFF${tag}`, /This coupon is no longer active/],
  ] as const) {
    expectError(await owner.post(`${shop.path}/billing/quote`, { couponCode: code }), 400, message);
  }
  expectError(await newUser().post(`${shop.path}/billing/quote`, {}), 404, /Company not found/);
  expectError(await owner.post(`${shop.path}/billing/quote`, { coupon: "X" }), 400, /unknown field coupon/);
  expectError(await admin.post("/admin/billing/offers", { kind: "coupon", name: "Dup", code: `big${tag}`, discountType: "flat", discountAmountPaise: 100 }), 409, /already exists/);
  expectError(await admin.post("/admin/billing/offers", { kind: "seasonal", name: "Bad", code: "X1X", discountType: "flat", discountAmountPaise: 100 }), 400, /has no code/);
  expectError(await admin.post("/admin/billing/offers", { kind: "coupon", name: "Bad", code: "OK1", discountType: "percent", discountPercent: 120 }), 400, /discountPercent/);

  expectStatus(await admin.patch(`/admin/billing/offers/${seasonal.id}`, { isActive: false }), 200);
});

test("paid checkout is refused until the platform seller details are set", async () => {
  const { owner, shop } = await unsubscribedShop();
  expectStatus(await admin.patch("/admin/billing/settings", { sellerGstin: "", sellerAddress: "" }), 200);
  expectError(await owner.post(`${shop.path}/billing/checkout`, {}), 400, /seller GSTIN and address are not set/);
  expectError(await admin.post(`/admin/billing/companies/${shop.id}/activate`, { amountPaidPaise: 1416000 }), 400, /seller GSTIN/);
  assert.equal(expectStatus(await owner.get(`${shop.path}/billing/status`), 200).onlinePaymentEnabled, false);

  expectError(await admin.patch("/admin/billing/settings", { sellerGstin: gstin("27") }), 400, /gstin state code must match/);
  const settings = expectStatus(
    await admin.patch("/admin/billing/settings", { sellerGstin: gstin("19"), sellerStateCode: "19", sellerAddress: "1 Park Street, Kolkata" }),
    200,
  );
  assert.equal(settings.defaultPlan.amountPaise, 1200000);
  assert.equal(expectStatus(await owner.get(`${shop.path}/billing/status`), 200).onlinePaymentEnabled, true);
});

test("100% coupon activates at checkout without Razorpay or an invoice, and caps apply after redemption", async () => {
  const tag = randomUUID().slice(0, 6).toUpperCase();
  const free = await offer({ kind: "coupon", name: "Free year", code: `FREE${tag}`, discountType: "percent", discountPercent: 100 });
  await offer({ kind: "coupon", name: "First only", code: `FIRST${tag}`, discountType: "flat", discountAmountPaise: 1000, firstPurchaseOnly: true });
  await offer({ kind: "coupon", name: "One use", code: `ONCE${tag}`, discountType: "percent", discountPercent: 100, maxRedemptions: 1 });

  const { owner, shop } = await unsubscribedShop();
  const result = expectStatus(await owner.post(`${shop.path}/billing/checkout`, { couponCode: `FREE${tag}` }), 200);
  assert.equal(result.mode, "free_activated");
  assert.equal(result.order.status, "paid");
  assert.equal(result.order.paymentMethod, "free_coupon");
  assert.equal(result.order.totalAmountPaise, 0);
  assert.equal(result.order.invoiceNo, null);
  assert.equal(result.billing.status, "active");
  assert.ok(YEAR_DAYS.includes(daysBetween(result.order.periodStartsAt, result.order.periodEndsAt)));
  expectStatus(await product(owner, shop), 201);
  expectError(await owner.get(`${shop.path}/billing/orders/${result.order.id}/invoice.pdf`), 404, /Invoice not found/);

  expectError(await owner.post(`${shop.path}/billing/quote`, { couponCode: `FREE${tag}` }), 400, /This business has already used this coupon/);
  expectError(await owner.post(`${shop.path}/billing/quote`, { couponCode: `FIRST${tag}` }), 400, /valid only on the first subscription purchase/);

  const first = await unsubscribedShop();
  expectStatus(await first.owner.post(`${first.shop.path}/billing/checkout`, { couponCode: `ONCE${tag}` }), 200);
  const second = await unsubscribedShop();
  expectError(await second.owner.post(`${second.shop.path}/billing/quote`, { couponCode: `ONCE${tag}` }), 400, /reached its redemption limit/);

  const offers = expectStatus(await admin.get("/admin/billing/offers"), 200) as Array<{ id: string; redemptionCount: number; lifecycleStatus: string }>;
  assert.equal(offers.find((item) => item.id === free.id)!.redemptionCount, 1);
  expectError(await admin.patch(`/admin/billing/offers/${free.id}`, { discountPercent: 50 }), 400, /has been redeemed, so discountPercent cannot change/);
  const disabled = expectStatus(await admin.patch(`/admin/billing/offers/${free.id}`, { isActive: false, name: "Free year (closed)" }), 200);
  assert.equal(disabled.lifecycleStatus, "disabled");
});

test("Razorpay: checkout, signature verify, idempotent webhook, renewal stacking, failures and refunds", async () => {
  const { owner, shop } = await unsubscribedShop();
  const checkout = expectStatus(await owner.post(`${shop.path}/billing/checkout`, {}), 200);
  assert.equal(checkout.mode, "razorpay");
  assert.equal(checkout.keyId, "rzp_test_e2e");
  assert.equal(checkout.amountPaise, 1416000);
  assert.match(checkout.razorpayOrderId, /^order_e2e/);
  const gateway = (await (await fetch(`${fakeRazorpay}/__orders`)).json()) as Array<{ id: string; amount: number; receipt: string }>;
  assert.deepEqual(gateway.find((order) => order.id === checkout.razorpayOrderId), { id: checkout.razorpayOrderId, amount: 1416000, currency: "INR", receipt: checkout.orderId });
  expectError(await product(owner, shop), 402, /SUBSCRIPTION_REQUIRED/);

  const verifyBody = { orderId: checkout.orderId, razorpayOrderId: checkout.razorpayOrderId, razorpayPaymentId: "pay_e2e_1" };
  expectError(await owner.post(`${shop.path}/billing/verify`, { ...verifyBody, razorpaySignature: "00".repeat(32) }), 400, /Invalid payment signature/);
  expectError(await owner.post(`${shop.path}/billing/verify`, { ...verifyBody, razorpayOrderId: "order_other", razorpaySignature: "x" }), 400, /not for this order/);
  const signature = checkoutSignature(checkout.razorpayOrderId, "pay_e2e_1");
  const verified = expectStatus(await owner.post(`${shop.path}/billing/verify`, { ...verifyBody, razorpaySignature: signature }), 200);
  assert.equal(verified.order.status, "paid");
  assert.match(verified.order.invoiceNo, /^MRB\/\d{4}-\d{2}\/\d{4}$/);
  assert.equal(verified.order.razorpayPaymentId, "pay_e2e_1");
  assert.equal(verified.billing.status, "active");
  const firstEnd = verified.billing.endsAt;
  assert.ok(YEAR_DAYS.includes(daysBetween(verified.order.periodStartsAt, firstEnd)));
  expectStatus(await product(owner, shop), 201);

  const again = expectStatus(await owner.post(`${shop.path}/billing/verify`, { ...verifyBody, razorpaySignature: signature }), 200);
  assert.equal(again.order.invoiceNo, verified.order.invoiceNo);
  assert.equal(again.billing.endsAt, firstEnd);
  const eventId = randomUUID();
  assert.deepEqual((await webhook(captured(checkout.razorpayOrderId, "pay_e2e_1", 1416000), eventId)).body, { received: true });
  assert.deepEqual((await webhook(captured(checkout.razorpayOrderId, "pay_e2e_1", 1416000), eventId)).body, { received: true, duplicate: true });
  assert.equal((await billingOf(owner, shop)).endsAt, firstEnd);
  assert.equal((await webhook(captured(checkout.razorpayOrderId, "pay_e2e_1", 1416000), randomUUID(), "wrong-secret")).status, 400);

  const pdf = await owner.get(`${shop.path}/billing/orders/${checkout.orderId}/invoice.pdf`);
  assert.equal(pdf.status, 200);
  assert.equal(pdf.headers.get("content-type"), "application/pdf");
  assert.match(pdf.headers.get("content-disposition") ?? "", /mRetail-Invoice-MRB-\d{4}-\d{2}-\d{4}\.pdf/);
  assert.ok(String(pdf.body).startsWith("%PDF-"));

  const renewal = expectStatus(await owner.post(`${shop.path}/billing/checkout`, {}), 200);
  assert.deepEqual((await webhook(captured(renewal.razorpayOrderId, "pay_e2e_2", 1416000))).body, { received: true });
  const renewed = await billingOf(owner, shop);
  assert.ok(YEAR_DAYS.includes(daysBetween(firstEnd, renewed.endsAt)));
  const renewalOrder = expectStatus(await admin.get(`/admin/billing/orders?q=pay_e2e_2`), 200).items[0];
  assert.equal(renewalOrder.periodStartsAt, firstEnd);
  assert.notEqual(renewalOrder.invoiceNo, verified.order.invoiceNo);

  const third = expectStatus(await owner.post(`${shop.path}/billing/checkout`, {}), 200);
  await webhook(captured(third.razorpayOrderId, "pay_e2e_3", 100));
  await webhook({ event: "payment.failed", payload: { payment: { entity: { id: "pay_e2e_4", order_id: third.razorpayOrderId, error_description: "Card declined" } } } });
  const pending = expectStatus(await admin.get(`/admin/billing/orders?companyId=${shop.id}&status=created`), 200).items[0];
  assert.equal(pending.id, third.orderId);
  assert.match(pending.note, /does not match the order total; not activated/);
  assert.match(pending.note, /Payment pay_e2e_4 failed: Card declined/);
  assert.equal((await billingOf(owner, shop)).endsAt, renewed.endsAt);
  await webhook(captured(third.razorpayOrderId, "pay_e2e_5", 1416000));
  const paidAfterFailure = expectStatus(await admin.get(`/admin/billing/orders?q=pay_e2e_5`), 200).items[0];
  assert.equal(paidAfterFailure.status, "paid");

  await webhook({ event: "refund.processed", payload: { refund: { entity: { id: "rfnd_e2e_1", payment_id: "pay_e2e_5", amount: 1416000 } } } });
  const refunded = expectStatus(await admin.get(`/admin/billing/orders?q=pay_e2e_5`), 200).items[0];
  assert.equal(refunded.status, "refunded");
  assert.match(refunded.note, /Refund rfnd_e2e_1/);
});

test("swagger documents the billing, webhook and admin routes", async () => {
  const response = await fetch(`${API_URL}/docs-json`);
  assert.equal(response.status, 200);
  const document = (await response.json()) as { paths: Record<string, Record<string, any>> };
  const path = (route: string) => document.paths[`/mretail/api${route}`];
  assert.ok(path("/companies/{companyId}").get.responses["200"].content["application/json"].schema.properties.billing);
  assert.equal(path("/companies/{companyId}/billing/quote").post.tags[0], "billing");
  assert.ok(path("/companies/{companyId}/billing/checkout").post.requestBody);
  assert.ok(path("/companies/{companyId}/billing/orders/{orderId}/invoice.pdf").get.responses["200"].content["application/pdf"]);
  assert.deepEqual(path("/webhooks/razorpay").post.security, []);
  assert.equal(path("/webhooks/razorpay").post.requestBody.content["application/json"].example.event, "payment.captured");
  assert.equal(path("/admin/billing/offers").post.tags[0], "admin billing");
  assert.ok(path("/admin/billing/companies").get.parameters.some((parameter: { name: string }) => parameter.name === "status"));
});

test("admin: manual paid and complimentary activation, custom days, cancel, lists and invoice", async () => {
  const local = await unsubscribedShop("19");
  const paid = expectStatus(
    await admin.post(`/admin/billing/companies/${local.shop.id}/activate`, { amountPaidPaise: 1416000, manualReference: "UTR123456", note: "NEFT" }),
    200,
  );
  assert.equal(paid.order.paymentMethod, "manual");
  assert.deepEqual(
    [paid.order.taxableAmountPaise, paid.order.cgstPaise, paid.order.sgstPaise, paid.order.igstPaise, paid.order.totalAmountPaise],
    [1200000, 108000, 108000, 0, 1416000],
  );
  assert.match(paid.order.invoiceNo, /^MRB\//);
  assert.equal(paid.billing.status, "active");
  const pdf = await admin.get(`/admin/billing/orders/${paid.order.id}/invoice.pdf`);
  assert.equal(pdf.status, 200);
  assert.ok(String(pdf.body).startsWith("%PDF-"));
  expectError(await newUser().get(`/admin/billing/orders/${paid.order.id}/invoice.pdf`), 403);

  const comp = await unsubscribedShop();
  const month = expectStatus(await admin.post(`/admin/billing/companies/${comp.shop.id}/activate`, { waivePayment: true, durationDays: 30 }), 200);
  assert.equal(month.order.invoiceNo, null);
  assert.equal(daysBetween(month.order.periodStartsAt, month.order.periodEndsAt), 30);
  assert.equal(month.billing.daysRemaining, 30);
  expectStatus(await product(comp.owner, comp.shop), 201);

  expectError(await admin.post(`/admin/billing/companies/${comp.shop.id}/activate`, { waivePayment: true, amountPaidPaise: 100 }), 400, /not both/);
  expectError(await admin.post(`/admin/billing/companies/${comp.shop.id}/activate`, {}), 400, /amountPaidPaise is required/);
  expectError(await admin.post(`/admin/billing/companies/${randomUUID()}/activate`, { waivePayment: true }), 404, /Company not found/);
  expectError(await comp.owner.post(`/admin/billing/companies/${comp.shop.id}/activate`, { waivePayment: true }), 403);

  const listed = expectStatus(await admin.get("/admin/billing/companies?status=active&limit=100"), 200);
  assert.ok(listed.items.length > 0);
  assert.ok(listed.items.every((item: { billing: { status: string } }) => item.billing.status === "active"));
  const company = expectStatus(await admin.get(`/admin/billing/companies?q=${encodeURIComponent((expectStatus(await comp.owner.get(comp.shop.path), 200)).legalName)}`), 200);
  assert.equal(company.items[0].id, comp.shop.id);
  assert.equal(company.items[0].owner.id, comp.owner.userId);
  assert.equal(company.items[0].paidOrders, 1);
  const manual = expectStatus(await admin.get(`/admin/billing/orders?paymentMethod=manual&companyId=${local.shop.id}`), 200);
  assert.equal(manual.total, 1);

  const cancelled = expectStatus(await admin.post(`/admin/billing/companies/${comp.shop.id}/cancel`, { note: "test cancel" }), 200);
  assert.equal(cancelled.cancelled, 1);
  assert.equal(cancelled.billing.status, "none");
  assert.equal(cancelled.billing.readOnly, true);
  expectError(await product(comp.owner, comp.shop), 402, /SUBSCRIPTION_REQUIRED/);
});
