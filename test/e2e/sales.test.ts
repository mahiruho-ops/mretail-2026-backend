import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { describe, test } from "node:test";
import {
  DAY,
  type Client,
  type Shop,
  createAndPost,
  createParty,
  createProduct,
  createShop,
  expectError,
  expectStatus,
  lotQty,
  newUser,
  postedOpeningStock,
} from "./helpers.ts";

async function stockedShop(lines: Array<{ qty: number; expiryDate?: string; gstPercent?: number; batchNo?: string }>, productFields: Record<string, unknown> = {}) {
  const user = newUser();
  const shop = await createShop(user);
  const product = await createProduct(user, shop, productFields);
  const opening = await postedOpeningStock(
    user,
    shop,
    lines.map((line) => ({ productId: product.id, unitId: shop.piece, unitCost: 50, ...line })),
  );
  const lots = opening.lines.map((line: any) => opening.lots.find((lot: any) => lot.openingStockLineId === line.id));
  return { user, shop, product, lots };
}

function sale(customerId: string, lines: Array<Record<string, unknown>>, extra: Record<string, unknown> = {}) {
  return { customerId, docDate: DAY, lines, ...extra };
}

async function customerBalance(user: Client, shop: Shop, customerId: string) {
  return expectStatus(await user.get(`${shop.path}/customer-balances/${customerId}`), 200);
}

describe("sale allocation and tax", () => {
  test("allocates by nearest non-expired expiry across lots, splits the discount, and taxes inclusive retail", async () => {
    const { user, shop, product, lots } = await stockedShop([
      { qty: 3, expiryDate: "2026-10-01" },
      { qty: 5, expiryDate: "2027-01-31" },
      { qty: 10, expiryDate: "2027-06-30" },
    ]);
    const [expired, near, far] = lots;
    const customer = await createParty(user, shop, "customers");

    expectError(
      await user.post(`${shop.path}/sale-invoices`, sale(customer.id, [{ productId: product.id, unitId: shop.piece, qty: 16, rate: 112 }])),
      400,
      /not enough stock/,
    );

    const draft = expectStatus(
      await user.post(`${shop.path}/sale-invoices`, sale(customer.id, [{ productId: product.id, unitId: shop.piece, qty: 7, rate: 112, discountAmount: 70 }])),
      201,
    );
    assert.equal(draft.taxMode, "inclusive");
    assert.deepEqual(
      draft.lines.map((line: any) => [line.lotId, line.qty, line.discountAmount, line.gstPercent]),
      [
        [near.id, 5, 50, 12],
        [far.id, 2, 20, 12],
      ],
    );
    assert.equal(draft.taxableTotal, 637.5);
    assert.equal(draft.cgstTotal, 38.25);
    assert.equal(draft.sgstTotal, 38.25);
    assert.equal(draft.grandTotal, 714);

    expectStatus(await user.patch(`${shop.path}/sale-invoices/${draft.id}`, { receipts: [{ mode: "cash", amount: 300 }] }), 200);
    const posted = expectStatus(await user.post(`${shop.path}/sale-invoices/${draft.id}/post`), 200);
    assert.equal(posted.docNo, "INV/2026-27/0001");
    assert.equal(posted.supplyType, "intra");
    assert.equal(posted.receipts[0].docNo, "RCT/2026-27/0001");
    assert.equal(await lotQty(user, shop, near.id), 0);
    assert.equal(await lotQty(user, shop, far.id), 8);
    assert.equal(await lotQty(user, shop, expired.id), 3);

    const balance = await customerBalance(user, shop, customer.id);
    assert.equal(balance.balance, 414);
    assert.equal(balance.sales[0].due, 414);

    expectError(await user.patch(`${shop.path}/sale-invoices/${draft.id}`, { note: "x" }), 400);
    expectError(await user.del(`${shop.path}/sale-invoices/${draft.id}`), 400);
  });

  test("a derived unit splits into fractional packs across lots", async () => {
    const { user, shop, product } = await stockedShop([{ qty: 6 }, { qty: 6 }]);
    const box = expectStatus(await user.post(`${shop.path}/units`, { name: "12 piece box", code: "BOX12", baseUnitId: shop.piece, factor: 12 }), 201);
    const draft = expectStatus(
      await user.post(`${shop.path}/sale-invoices`, sale(shop.cashCustomerId, [{ productId: product.id, unitId: box.id, qty: 1, rate: 1200 }])),
      201,
    );
    assert.deepEqual(draft.lines.map((line: any) => [line.qty, line.baseQty]), [[0.5, 6], [0.5, 6]]);
    assert.equal(draft.grandTotal, 1200);
  });

  test("wholesale defaults to exclusive, tax mode can be switched, and GST can be overridden", async () => {
    const { user, shop, product } = await stockedShop([{ qty: 10 }]);
    const customer = await createParty(user, shop, "customers");
    const wholesale = expectStatus(
      await user.post(`${shop.path}/sale-invoices`, sale(customer.id, [{ productId: product.id, unitId: shop.piece, qty: 1, rate: 100 }], { saleType: "wholesale" })),
      201,
    );
    assert.equal(wholesale.taxMode, "exclusive");
    assert.equal(wholesale.taxableTotal, 100);
    assert.equal(wholesale.grandTotal, 112);

    const switched = expectStatus(await user.patch(`${shop.path}/sale-invoices/${wholesale.id}`, { taxMode: "inclusive" }), 200);
    assert.equal(switched.taxableTotal, 89.29);
    assert.equal(switched.grandTotal, 100);

    const override = expectStatus(
      await user.post(`${shop.path}/sale-invoices`, sale(customer.id, [{ productId: product.id, unitId: shop.piece, qty: 1, rate: 105, gstPercent: 5 }])),
      201,
    );
    assert.equal(override.lines[0].gstPercent, 5);
    assert.equal(override.taxableTotal, 100);
  });

  test("inter-state customer pays IGST; a customer with no state is intra-state", async () => {
    const { user, shop, product } = await stockedShop([{ qty: 10 }]);
    const outside = await createParty(user, shop, "customers", { stateCode: "29", stateName: "Karnataka" });
    const noState = await createParty(user, shop, "customers", { stateCode: null, stateName: null });
    const inter = expectStatus(
      await user.post(`${shop.path}/sale-invoices`, sale(outside.id, [{ productId: product.id, unitId: shop.piece, qty: 1, rate: 112 }])),
      201,
    );
    assert.equal(inter.igstTotal, 12);
    assert.equal(inter.cgstTotal, 0);
    const intra = expectStatus(
      await user.post(`${shop.path}/sale-invoices`, sale(noState.id, [{ productId: product.id, unitId: shop.piece, qty: 1, rate: 112 }])),
      201,
    );
    assert.equal(intra.cgstTotal, 6);
    assert.equal(intra.igstTotal, 0);
  });

  test("a service line has no lot and uses the product HSN and GST", async () => {
    const user = newUser();
    const shop = await createShop(user);
    const service = await createProduct(user, shop, { type: "service", gstPercent: 18, hsn: "9987" });
    const draft = expectStatus(
      await user.post(`${shop.path}/sale-invoices`, sale(shop.cashCustomerId, [{ productId: service.id, unitId: shop.piece, qty: 1, rate: 118 }])),
      201,
    );
    assert.equal(draft.lines[0].lotId, null);
    assert.equal(draft.lines[0].hsn, "9987");
    assert.equal(draft.lines[0].gstPercent, 18);
    assert.equal(draft.taxableTotal, 100);
  });
});

describe("batch-tracked products and expiry", () => {
  test("the user picks the lot; expired lots are rejected; GST and HSN come from the lot", async () => {
    const { user, shop, product, lots } = await stockedShop(
      [
        { qty: 5, batchNo: "B1", expiryDate: "2026-11-01" },
        { qty: 5, batchNo: "B2", expiryDate: "2027-12-31", gstPercent: 5 },
      ],
      { trackBatch: true, trackExpiry: true },
    );
    const [expired, good] = lots;
    const line = { productId: product.id, unitId: shop.piece, qty: 2, rate: 105 };
    expectError(await user.post(`${shop.path}/sale-invoices`, sale(shop.cashCustomerId, [line])), 400, /lot is required/);
    expectError(await user.post(`${shop.path}/sale-invoices`, sale(shop.cashCustomerId, [{ ...line, lotId: expired.id }])), 400, /expired/);
    const draft = expectStatus(await user.post(`${shop.path}/sale-invoices`, sale(shop.cashCustomerId, [{ ...line, lotId: good.id }])), 201);
    assert.equal(draft.lines[0].gstPercent, 5);
    assert.equal(draft.lines[0].batchNo, "B2");

    const sellable = expectStatus(await user.get(`${shop.path}/stock/lots?productId=${product.id}&sellableOn=${DAY}`), 200);
    assert.deepEqual(sellable.items.map((lot: any) => lot.id), [good.id]);
  });

  test("post rejects a lot that expired before a changed invoice date", async () => {
    const { user, shop, product } = await stockedShop([{ qty: 3, expiryDate: "2026-10-01" }]);
    const draft = expectStatus(
      await user.post(`${shop.path}/sale-invoices`, {
        ...sale(shop.cashCustomerId, [{ productId: product.id, unitId: shop.piece, qty: 1, rate: 112 }]),
        docDate: "2026-09-01",
        receipts: [{ mode: "cash", amount: 112 }],
      }),
      201,
    );
    expectStatus(await user.patch(`${shop.path}/sale-invoices/${draft.id}`, { docDate: DAY }), 200);
    expectError(await user.post(`${shop.path}/sale-invoices/${draft.id}/post`), 400, /expired/);
  });
});

describe("cash customer", () => {
  test("a walk-in sale posts only when receipts cover the total", async () => {
    const { user, shop, product } = await stockedShop([{ qty: 10 }]);
    const unpaid = expectStatus(
      await user.post(`${shop.path}/sale-invoices`, sale(shop.cashCustomerId, [{ productId: product.id, unitId: shop.piece, qty: 1, rate: 112 }], { receipts: [{ mode: "cash", amount: 100 }] })),
      201,
    );
    expectError(await user.post(`${shop.path}/sale-invoices/${unpaid.id}/post`), 400, /fully paid/);
    expectStatus(await user.patch(`${shop.path}/sale-invoices/${unpaid.id}`, { receipts: [{ mode: "cash", amount: 112 }] }), 200);
    expectStatus(await user.post(`${shop.path}/sale-invoices/${unpaid.id}/post`), 200);
  });

  test("a counter exchange uses only same-day cash credit", async () => {
    const { user, shop, product } = await stockedShop([{ qty: 20 }]);
    const one = { productId: product.id, unitId: shop.piece, qty: 1, rate: 112 };
    const paid = (docDate: string) => sale(shop.cashCustomerId, [one], { docDate, receipts: [{ mode: "cash", amount: 112 }] });

    const yesterday = await createAndPost(user, shop, "sale-invoices", paid("2026-11-29"));
    await createAndPost(user, shop, "credit-notes", { saleInvoiceId: yesterday.id, docDate: "2026-11-29", lines: [{ saleLineId: yesterday.lines[0].id, qty: 1 }] });

    const exchange = expectStatus(
      await user.post(`${shop.path}/sale-invoices`, sale(shop.cashCustomerId, [{ ...one, qty: 2 }], { creditToApply: 112, receipts: [{ mode: "cash", amount: 112 }] })),
      201,
    );
    expectError(await user.post(`${shop.path}/sale-invoices/${exchange.id}/post`), 400, /same day/);

    const today = await createAndPost(user, shop, "sale-invoices", paid(DAY));
    await createAndPost(user, shop, "credit-notes", { saleInvoiceId: today.id, docDate: DAY, lines: [{ saleLineId: today.lines[0].id, qty: 1 }] });
    const posted = expectStatus(await user.post(`${shop.path}/sale-invoices/${exchange.id}/post`), 200);
    assert.equal(posted.creditToApply, 112);

    const again = expectStatus(
      await user.post(`${shop.path}/sale-invoices`, sale(shop.cashCustomerId, [one], { creditToApply: 112 })),
      201,
    );
    expectError(await user.post(`${shop.path}/sale-invoices/${again.id}/post`), 400, /same day/);
  });
});

describe("receipts and customer credit", () => {
  test("a standalone receipt is capped at the invoice due", async () => {
    const { user, shop, product } = await stockedShop([{ qty: 10 }]);
    const customer = await createParty(user, shop, "customers");
    const invoice = await createAndPost(user, shop, "sale-invoices", sale(customer.id, [{ productId: product.id, unitId: shop.piece, qty: 1, rate: 112 }]));
    const body = (amount: number) => ({ saleInvoiceId: invoice.id, docDate: DAY, mode: "upi", amount });
    expectError(await user.post(`${shop.path}/receipts`, body(200)), 400, /exceeds/);
    const receipt = expectStatus(await user.post(`${shop.path}/receipts`, body(100)), 201);
    expectError(await user.patch(`${shop.path}/receipts/${receipt.id}`, { amount: 200 }), 400, /exceeds/);
    const other = expectStatus(await user.post(`${shop.path}/receipts`, body(100)), 201);
    expectStatus(await user.post(`${shop.path}/receipts/${other.id}/post`), 200);
    expectError(await user.post(`${shop.path}/receipts/${receipt.id}/post`), 400, /exceeds/);
    expectStatus(await user.patch(`${shop.path}/receipts/${receipt.id}`, { amount: 12 }), 200);
    const posted = expectStatus(await user.post(`${shop.path}/receipts/${receipt.id}/post`), 200);
    assert.equal(posted.due, 0);
    expectError(await user.patch(`${shop.path}/receipts/${receipt.id}`, { amount: 1 }), 400);
  });

  test("credit used on an invoice comes back when that invoice is returned", async () => {
    const { user, shop, product } = await stockedShop([{ qty: 10 }]);
    const customer = await createParty(user, shop, "customers");
    const one = [{ productId: product.id, unitId: shop.piece, qty: 1, rate: 112 }];

    const invoiceA = await createAndPost(user, shop, "sale-invoices", sale(customer.id, one, { receipts: [{ mode: "cash", amount: 112 }] }));
    await createAndPost(user, shop, "credit-notes", { saleInvoiceId: invoiceA.id, docDate: DAY, lines: [{ saleLineId: invoiceA.lines[0].id, qty: 1 }] });
    let state = await customerBalance(user, shop, customer.id);
    assert.equal(state.unappliedCredit, 112);

    const tooMuch = expectStatus(await user.post(`${shop.path}/sale-invoices`, sale(customer.id, [{ ...one[0], qty: 3 }], { creditToApply: 200 })), 201);
    expectError(await user.post(`${shop.path}/sale-invoices/${tooMuch.id}/post`), 400, /credit is not available/);

    const invoiceB = await createAndPost(user, shop, "sale-invoices", sale(customer.id, one, { creditToApply: 112 }));
    state = await customerBalance(user, shop, customer.id);
    assert.equal(state.unappliedCredit, 0);
    assert.equal(state.sales.find((row: any) => row.id === invoiceB.id).due, 0);

    await createAndPost(user, shop, "credit-notes", { saleInvoiceId: invoiceB.id, docDate: DAY, lines: [{ saleLineId: invoiceB.lines[0].id, qty: 1 }] });
    state = await customerBalance(user, shop, customer.id);
    assert.equal(state.balance, -112);
    assert.equal(state.unappliedCredit, 112, "credit used on invoice B must come back when invoice B is returned");
  });
});

describe("credit note", () => {
  test("return moves the lot up, price cut does not, and both are capped by the sale line value", async () => {
    const { user, shop, product, lots } = await stockedShop([{ qty: 10 }]);
    const customer = await createParty(user, shop, "customers");
    const invoice = await createAndPost(user, shop, "sale-invoices", sale(customer.id, [{ productId: product.id, unitId: shop.piece, qty: 2, rate: 112 }]));
    const lineId = invoice.lines[0].id;
    assert.equal(await lotQty(user, shop, lots[0].id), 8);

    const ret = await createAndPost(user, shop, "credit-notes", { saleInvoiceId: invoice.id, docDate: DAY, lines: [{ saleLineId: lineId, qty: 1 }] });
    assert.equal(ret.taxableTotal, 100);
    assert.equal(ret.grandTotal, 112);
    assert.equal(ret.docNo, "CN/2026-27/0001");
    assert.equal(await lotQty(user, shop, lots[0].id), 9);

    expectError(await user.post(`${shop.path}/credit-notes`, { saleInvoiceId: invoice.id, docDate: DAY, lines: [{ saleLineId: lineId, qty: 2 }] }), 400, /exceeds/);
    expectError(
      await user.post(`${shop.path}/credit-notes`, { saleInvoiceId: invoice.id, docDate: DAY, lines: [{ saleLineId: lineId, qty: 1, amount: 1 }] }),
      400,
      /only for a price cut/,
    );

    const cut = await createAndPost(user, shop, "credit-notes", { saleInvoiceId: invoice.id, docDate: DAY, lines: [{ saleLineId: lineId, qty: 0, amount: 56 }] });
    assert.equal(cut.grandTotal, 56);
    assert.equal(await lotQty(user, shop, lots[0].id), 9);

    // 112 returned + 56 cut = 168 of 224; 57 more would pass the line value.
    expectError(
      await user.post(`${shop.path}/credit-notes`, { saleInvoiceId: invoice.id, docDate: DAY, lines: [{ saleLineId: lineId, qty: 0, amount: 57 }] }),
      400,
      /exceeds the value left/,
    );

    const balance = await customerBalance(user, shop, customer.id);
    assert.equal(balance.balance, 224 - 112 - 56);
  });

  test("a free (rate 0) sale line can be returned to stock at zero value", async () => {
    const { user, shop, product, lots } = await stockedShop([{ qty: 10 }]);
    const invoice = await createAndPost(
      user,
      shop,
      "sale-invoices",
      sale(shop.cashCustomerId, [
        { productId: product.id, unitId: shop.piece, qty: 2, rate: 112 },
        { productId: product.id, unitId: shop.piece, qty: 1, rate: 0 },
      ], { receipts: [{ mode: "cash", amount: 224 }] }),
    );
    const free = invoice.lines.find((line: any) => line.rate === 0);
    const ret = await createAndPost(user, shop, "credit-notes", { saleInvoiceId: invoice.id, docDate: DAY, lines: [{ saleLineId: free.id, qty: 1 }] });
    assert.equal(ret.grandTotal, 0);
    assert.equal(await lotQty(user, shop, lots[0].id), 8);
  });
});

describe("print, stock and balance lists", () => {
  test("print returns GSTIN, HSN, taxable value and the tax split for posted documents only", async () => {
    const { user, shop, product } = await stockedShop([{ qty: 10 }]);
    const customer = await createParty(user, shop, "customers", { gstin: "27AAAPL1234C1ZE" });
    const draft = expectStatus(
      await user.post(`${shop.path}/sale-invoices`, sale(customer.id, [{ productId: product.id, unitId: shop.piece, qty: 1, rate: 112 }])),
      201,
    );
    expectError(await user.get(`${shop.path}/sale-invoices/${draft.id}/print`), 400);
    const posted = expectStatus(await user.post(`${shop.path}/sale-invoices/${draft.id}/post`), 200);

    const print = expectStatus(await user.get(`${shop.path}/sale-invoices/${draft.id}/print`), 200);
    const company = expectStatus(await user.get(shop.path), 200);
    assert.equal(print.kind, "sale_invoice");
    assert.equal(print.company.gstin, company.gstin);
    assert.equal(print.party.gstin, "27AAAPL1234C1ZE");
    assert.equal(print.lines[0].hsn, "3004");
    assert.equal(print.lines[0].taxableValue, 100);
    assert.equal(print.cgstTotal, 6);
    assert.equal(print.sgstTotal, 6);
    assert.equal(print.supplyType, "intra");

    const note = await createAndPost(user, shop, "credit-notes", { saleInvoiceId: draft.id, docDate: DAY, lines: [{ saleLineId: posted.lines[0].id, qty: 1 }] });
    const notePrint = expectStatus(await user.get(`${shop.path}/credit-notes/${note.id}/print`), 200);
    assert.equal(notePrint.sourceDocNo, print.docNo);
  });

  test("receipt and payment print as vouchers against their invoice or bill", async () => {
    const { user, shop, product } = await stockedShop([{ qty: 10 }]);
    const customer = await createParty(user, shop, "customers", { gstin: "27AAAPL1234C1ZE" });
    const supplier = await createParty(user, shop, "suppliers");
    const invoice = await createAndPost(user, shop, "sale-invoices", sale(customer.id, [{ productId: product.id, unitId: shop.piece, qty: 1, rate: 112 }]));
    const draftReceipt = expectStatus(await user.post(`${shop.path}/receipts`, { saleInvoiceId: invoice.id, docDate: DAY, mode: "upi", amount: 50 }), 201);
    expectError(await user.get(`${shop.path}/receipts/${draftReceipt.id}/print`), 400, /posted receipt/);
    const receipt = expectStatus(await user.post(`${shop.path}/receipts/${draftReceipt.id}/post`), 200);

    const receiptPrint = expectStatus(await user.get(`${shop.path}/receipts/${receipt.id}/print`), 200);
    assert.equal(receiptPrint.kind, "receipt");
    assert.equal(receiptPrint.docNo, receipt.docNo);
    assert.equal(receiptPrint.mode, "upi");
    assert.equal(receiptPrint.amount, 50);
    assert.equal(receiptPrint.sourceDocNo, invoice.docNo);
    assert.equal(receiptPrint.sourceGrandTotal, 112);
    assert.equal(receiptPrint.party.gstin, "27AAAPL1234C1ZE");
    assert.equal(receiptPrint.company.gstin, expectStatus(await user.get(shop.path), 200).gstin);

    const bill = await createAndPost(user, shop, "purchase-bills", { supplierId: supplier.id, docDate: DAY, lines: [{ productId: product.id, unitId: shop.piece, qty: 1, rate: 100 }] });
    const payment = await createAndPost(user, shop, "payments", { purchaseBillId: bill.id, docDate: DAY, mode: "cash", amount: 40 });
    const paymentPrint = expectStatus(await user.get(`${shop.path}/payments/${payment.id}/print`), 200);
    assert.equal(paymentPrint.kind, "payment");
    assert.equal(paymentPrint.amount, 40);
    assert.equal(paymentPrint.sourceDocNo, bill.docNo);
    assert.equal(paymentPrint.party.name, supplier.name);

    expectError(await user.get(`${shop.path}/receipts/${randomUUID()}/print`), 404);
    expectError(await user.get(`${shop.path}/payments/${randomUUID()}/print`), 404);
    expectError(await newUser().get(`${shop.path}/receipts/${receipt.id}/print`), 404);
  });

  test("customer balances list filters non-zero balances", async () => {
    const { user, shop, product } = await stockedShop([{ qty: 10 }]);
    const owing = await createParty(user, shop, "customers", { name: "Owes Money" });
    await createParty(user, shop, "customers", { name: "Settled" });
    await createAndPost(user, shop, "sale-invoices", sale(owing.id, [{ productId: product.id, unitId: shop.piece, qty: 1, rate: 112 }]));
    const all = expectStatus(await user.get(`${shop.path}/customer-balances`), 200);
    assert.equal(all.total, 3);
    const nonZero = expectStatus(await user.get(`${shop.path}/customer-balances?nonZero=true`), 200);
    assert.deepEqual(nonZero.items.map((row: any) => [row.name, row.balance]), [["Owes Money", 112]]);
  });
});
