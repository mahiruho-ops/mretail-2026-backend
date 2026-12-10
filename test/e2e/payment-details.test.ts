import assert from "node:assert/strict";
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
  newUser,
  postedOpeningStock,
} from "./helpers.ts";

const none = { referenceNo: null, upiId: null, cardLast4: null, cardNetwork: null };

const details = (row: any) => ({ referenceNo: row.referenceNo, upiId: row.upiId, cardLast4: row.cardLast4, cardNetwork: row.cardNetwork });

// Rows saved in one transaction share created_at, so their order is not fixed.
const byMode = (rows: any[]) => [...rows].sort((a, b) => a.mode.localeCompare(b.mode)).map((row) => [row.status, row.mode, details(row)]);

async function postedSale(user: Client, shop: Shop, customerId: string, rate = 1000): Promise<any> {
  const product = await createProduct(user, shop);
  await postedOpeningStock(user, shop, [{ productId: product.id, unitId: shop.piece, qty: 10, unitCost: 10 }]);
  return createAndPost(user, shop, "sale-invoices", { customerId, docDate: DAY, lines: [{ productId: product.id, unitId: shop.piece, qty: 1, rate }] });
}

async function postedBill(user: Client, shop: Shop, supplierId: string, extra: Record<string, unknown> = {}): Promise<any> {
  const product = await createProduct(user, shop);
  return createAndPost(user, shop, "purchase-bills", {
    supplierId,
    docDate: DAY,
    taxMode: "inclusive",
    lines: [{ productId: product.id, unitId: shop.piece, qty: 10, rate: 100 }],
    ...extra,
  });
}

describe("card mode and payment details", () => {
  test("standalone receipts and payments take card mode and optional details, and show them on prints and ledgers", async () => {
    const user = newUser();
    const shop = await createShop(user);
    const customer = await createParty(user, shop, "customers");
    const supplier = await createParty(user, shop, "suppliers");
    const sale = await postedSale(user, shop, customer.id);
    const bill = await postedBill(user, shop, supplier.id);

    const card = await createAndPost(user, shop, "receipts", {
      saleInvoiceId: sale.id,
      docDate: DAY,
      mode: "card",
      amount: 100,
      cardLast4: "4242",
      cardNetwork: "VISA",
      referenceNo: " RRN123456 ",
    });
    assert.equal(card.mode, "card");
    assert.deepEqual(details(card), { referenceNo: "RRN123456", upiId: null, cardLast4: "4242", cardNetwork: "visa" });
    const bare = await createAndPost(user, shop, "receipts", { saleInvoiceId: sale.id, docDate: DAY, mode: "card", amount: 50, ...none });
    assert.deepEqual(details(bare), none);
    const legacy = await createAndPost(user, shop, "receipts", { saleInvoiceId: sale.id, docDate: DAY, mode: "cash", amount: 10 });
    assert.deepEqual(details(legacy), none);

    const upi = await createAndPost(user, shop, "payments", {
      purchaseBillId: bill.id,
      docDate: DAY,
      mode: "upi",
      amount: 100,
      referenceNo: "UTR432198765432",
      upiId: "supplier@okaxis",
    });
    assert.deepEqual(details(upi), { referenceNo: "UTR432198765432", upiId: "supplier@okaxis", cardLast4: null, cardNetwork: null });
    const blank = await createAndPost(user, shop, "payments", {
      purchaseBillId: bill.id,
      docDate: DAY,
      mode: "upi",
      amount: 10,
      referenceNo: "",
      upiId: "",
    });
    assert.deepEqual(details(blank), none);
    const bank = await createAndPost(user, shop, "payments", { purchaseBillId: bill.id, docDate: DAY, mode: "bank", amount: 20, referenceNo: "NEFT998877" });
    assert.equal(bank.referenceNo, "NEFT998877");
    const cardPayment = await createAndPost(user, shop, "payments", {
      purchaseBillId: bill.id,
      docDate: DAY,
      mode: "card",
      amount: 30,
      cardLast4: "0005",
      cardNetwork: "rupay",
    });

    const listed = expectStatus(await user.get(`${shop.path}/receipts?saleInvoiceId=${sale.id}`), 200);
    assert.deepEqual(details(listed.items.find((item: any) => item.id === card.id)), details(card));
    assert.deepEqual(details(expectStatus(await user.get(`${shop.path}/payments/${upi.id}`), 200)), details(upi));

    const receiptPrint = expectStatus(await user.get(`${shop.path}/receipts/${card.id}/print`), 200);
    assert.equal(receiptPrint.mode, "card");
    assert.deepEqual(details(receiptPrint), details(card));
    const paymentPrint = expectStatus(await user.get(`${shop.path}/payments/${cardPayment.id}/print`), 200);
    assert.equal(paymentPrint.mode, "card");
    assert.deepEqual(details(paymentPrint), { referenceNo: null, upiId: null, cardLast4: "0005", cardNetwork: "rupay" });

    const customerLedger = expectStatus(await user.get(`${shop.path}/customer-balances/${customer.id}`), 200);
    assert.deepEqual(details(customerLedger.receipts.find((row: any) => row.id === card.id)), details(card));
    const supplierLedger = expectStatus(await user.get(`${shop.path}/supplier-balances/${supplier.id}`), 200);
    assert.deepEqual(details(supplierLedger.payments.find((row: any) => row.id === upi.id)), details(upi));
    assert.equal(supplierLedger.payments.find((row: any) => row.id === cardPayment.id).mode, "card");
  });

  test("bad formats and details that do not fit the mode are refused", async () => {
    const user = newUser();
    const shop = await createShop(user);
    const customer = await createParty(user, shop, "customers");
    const supplier = await createParty(user, shop, "suppliers");
    const sale = await postedSale(user, shop, customer.id);
    const bill = await postedBill(user, shop, supplier.id);
    const receipt = (extra: Record<string, unknown>) => user.post(`${shop.path}/receipts`, { saleInvoiceId: sale.id, docDate: DAY, mode: "card", amount: 10, ...extra });
    const payment = (extra: Record<string, unknown>) => user.post(`${shop.path}/payments`, { purchaseBillId: bill.id, docDate: DAY, amount: 10, ...extra });

    expectError(await receipt({ mode: "cheque" }), 400, /mode must be cash, upi, card, or bank/);
    for (const cardLast4 of ["123", "12345", "12ab"]) {
      expectError(await receipt({ cardLast4 }), 400, /cardLast4 must be 4 digits/);
    }
    expectError(await receipt({ cardLast4: 4242 }), 400, /cardLast4 must be a string/);
    expectError(await receipt({ cardNetwork: "diners" }), 400, /cardNetwork must be visa, mastercard, rupay, amex, or other/);
    expectError(await receipt({ referenceNo: "R".repeat(101) }), 400, /referenceNo must be at most 100 characters/);
    expectError(await payment({ mode: "upi", upiId: "not-a-vpa" }), 400, /upiId must be a UPI ID/);
    expectError(await payment({ mode: "upi", upiId: "ravi kumar@okhdfc" }), 400, /upiId must be a UPI ID/);
    expectError(await receipt({ cardNumber: "4242424242424242" }), 400, /cardNumber/);

    expectError(await payment({ mode: "upi", cardLast4: "4242" }), 400, /cardLast4 is only allowed for card mode/);
    expectError(await receipt({ upiId: "ravi@okhdfcbank" }), 400, /upiId is only allowed for upi mode/);
    expectError(await receipt({ mode: "cash", referenceNo: "ABC" }), 400, /referenceNo is not allowed for cash mode/);
    expectError(await payment({ mode: "bank", upiId: "ravi@okhdfcbank" }), 400, /upiId is only allowed for upi mode/);
    expectError(await payment({ mode: "bank", cardNetwork: "visa" }), 400, /cardNetwork is only allowed for card mode/);

    const listed = expectStatus(await user.get(`${shop.path}/receipts?saleInvoiceId=${sale.id}`), 200);
    assert.equal(listed.total, 0);
  });

  test("a draft switching mode keeps the details that still fit and clears the rest", async () => {
    const user = newUser();
    const shop = await createShop(user);
    const customer = await createParty(user, shop, "customers");
    const supplier = await createParty(user, shop, "suppliers");
    const sale = await postedSale(user, shop, customer.id);
    const bill = await postedBill(user, shop, supplier.id);

    const draft = expectStatus(
      await user.post(`${shop.path}/receipts`, {
        saleInvoiceId: sale.id,
        docDate: DAY,
        mode: "card",
        amount: 100,
        cardLast4: "4242",
        cardNetwork: "visa",
        referenceNo: "RRN1",
      }),
      201,
    );
    const path = `${shop.path}/receipts/${draft.id}`;
    const toUpi = expectStatus(await user.patch(path, { mode: "upi" }), 200);
    assert.deepEqual(details(toUpi), { referenceNo: "RRN1", upiId: null, cardLast4: null, cardNetwork: null });
    const withVpa = expectStatus(await user.patch(path, { upiId: "ravi@okhdfcbank" }), 200);
    assert.equal(withVpa.upiId, "ravi@okhdfcbank");
    assert.equal(withVpa.referenceNo, "RRN1");
    expectError(await user.patch(path, { cardLast4: "1111" }), 400, /cardLast4 is only allowed for card mode/);
    const amountOnly = expectStatus(await user.patch(path, { amount: 90 }), 200);
    assert.equal(amountOnly.amount, 90);
    assert.deepEqual(details(amountOnly), details(withVpa));
    expectError(await user.patch(path, { mode: "cash", referenceNo: "ABC" }), 400, /referenceNo is not allowed for cash mode/);
    const toCash = expectStatus(await user.patch(path, { mode: "cash" }), 200);
    assert.equal(toCash.mode, "cash");
    assert.deepEqual(details(toCash), none);
    const backToCard = expectStatus(await user.patch(path, { mode: "card", cardLast4: "9999", cardNetwork: "Amex" }), 200);
    assert.deepEqual(details(backToCard), { referenceNo: null, upiId: null, cardLast4: "9999", cardNetwork: "amex" });
    const cleared = expectStatus(await user.patch(path, { cardLast4: "" }), 200);
    assert.equal(cleared.cardLast4, null);
    assert.equal(cleared.cardNetwork, "amex");

    expectStatus(await user.post(`${path}/post`), 200);
    expectError(await user.patch(path, { referenceNo: "LATE" }), 400, /posted receipt cannot be changed/);

    const payment = expectStatus(
      await user.post(`${shop.path}/payments`, { purchaseBillId: bill.id, docDate: DAY, mode: "upi", amount: 50, upiId: "supplier@okaxis", referenceNo: "UTR1" }),
      201,
    );
    const toBank = expectStatus(await user.patch(`${shop.path}/payments/${payment.id}`, { mode: "bank" }), 200);
    assert.deepEqual(details(toBank), { referenceNo: "UTR1", upiId: null, cardLast4: null, cardNetwork: null });
    expectStatus(await user.post(`${shop.path}/payments/${payment.id}/post`), 200);
    expectError(await user.patch(`${shop.path}/payments/${payment.id}`, { mode: "cash" }), 400, /posted payment cannot be changed/);
  });

  test("inline sale receipts and purchase bill payments carry the details through post", async () => {
    const user = newUser();
    const shop = await createShop(user);
    const supplier = await createParty(user, shop, "suppliers");
    const product = await createProduct(user, shop);
    await postedOpeningStock(user, shop, [{ productId: product.id, unitId: shop.piece, qty: 10, unitCost: 10 }]);

    expectError(
      await user.post(`${shop.path}/sale-invoices`, {
        customerId: shop.cashCustomerId,
        docDate: DAY,
        lines: [{ productId: product.id, unitId: shop.piece, qty: 1, rate: 100 }],
        receipts: [{ mode: "upi", amount: 100, cardLast4: "4242" }],
      }),
      400,
      /cardLast4 is only allowed for card mode/,
    );
    const sale = await createAndPost(user, shop, "sale-invoices", {
      customerId: shop.cashCustomerId,
      docDate: DAY,
      lines: [{ productId: product.id, unitId: shop.piece, qty: 3, rate: 100 }],
      receipts: [
        { mode: "cash", amount: 100 },
        { mode: "card", amount: 100, cardLast4: "4242", cardNetwork: "Mastercard", referenceNo: "RRN777" },
        { mode: "upi", amount: 100, upiId: "walkin@ybl", referenceNo: "UTR777" },
      ],
    });
    assert.deepEqual(byMode(sale.receipts), [
      ["posted", "card", { referenceNo: "RRN777", upiId: null, cardLast4: "4242", cardNetwork: "mastercard" }],
      ["posted", "cash", none],
      ["posted", "upi", { referenceNo: "UTR777", upiId: "walkin@ybl", cardLast4: null, cardNetwork: null }],
    ]);
    const saleAgain = expectStatus(await user.get(`${shop.path}/sale-invoices/${sale.id}`), 200);
    assert.deepEqual(byMode(saleAgain.receipts), byMode(sale.receipts));

    const bill = await postedBill(user, shop, supplier.id, {
      payments: [
        { mode: "card", amount: 400, cardLast4: "1234", cardNetwork: "rupay" },
        { mode: "upi", amount: 600, upiId: "supplier@okaxis", referenceNo: "UTR888" },
      ],
    });
    assert.deepEqual(byMode(bill.payments), [
      ["posted", "card", { referenceNo: null, upiId: null, cardLast4: "1234", cardNetwork: "rupay" }],
      ["posted", "upi", { referenceNo: "UTR888", upiId: "supplier@okaxis", cardLast4: null, cardNetwork: null }],
    ]);
    const billAgain = expectStatus(await user.get(`${shop.path}/purchase-bills/${bill.id}`), 200);
    assert.deepEqual(byMode(billAgain.payments), byMode(bill.payments));
  });
});
