import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  DAY,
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

describe("opening stock", () => {
  test("posting creates one lot per line in the base unit, with cost per base unit", async () => {
    const user = newUser();
    const shop = await createShop(user);
    const box = expectStatus(await user.post(`${shop.path}/units`, { name: "12 piece box", code: "BOX12", baseUnitId: shop.piece, factor: 12 }), 201);
    const product = await createProduct(user, shop);
    const posted = await postedOpeningStock(user, shop, [
      { productId: product.id, unitId: shop.piece, qty: 10, unitCost: 50 },
      { productId: product.id, unitId: box.id, qty: 2, unitCost: 120, gstPercent: 5 },
    ]);
    assert.equal(posted.status, "posted");
    assert.equal(posted.docNo, "OS/2026-27/0001");
    assert.equal(posted.lots.length, 2);
    const boxLot = posted.lots.find((lot: any) => lot.qtyOnHand === 24);
    assert.ok(boxLot, "2 boxes of 12 should be 24 pieces");
    assert.equal(boxLot.unitCost, 10);
    assert.equal(boxLot.gstPercent, 5);

    const stock = expectStatus(await user.get(`${shop.path}/stock?search=${product.sku}`), 200);
    assert.equal(stock.items[0].qtyOnHand, 34);
    assert.equal(stock.items[0].lotCount, 2);
  });

  test("batch and expiry are required only when the product tracks them; services are rejected", async () => {
    const user = newUser();
    const shop = await createShop(user);
    const batched = await createProduct(user, shop, { trackBatch: true, trackExpiry: true });
    const service = await createProduct(user, shop, { type: "service", gstPercent: 18 });

    expectError(
      await user.post(`${shop.path}/opening-stocks`, { docDate: DAY, lines: [{ productId: batched.id, unitId: shop.piece, qty: 1, unitCost: 1, expiryDate: "2027-01-01" }] }),
      400,
      /batch number is required/,
    );
    expectError(
      await user.post(`${shop.path}/opening-stocks`, { docDate: DAY, lines: [{ productId: batched.id, unitId: shop.piece, qty: 1, unitCost: 1, batchNo: "B1" }] }),
      400,
      /expiry date is required/,
    );
    const draft = expectStatus(await user.post(`${shop.path}/opening-stocks`, { docDate: DAY }), 201);
    expectError(
      await user.patch(`${shop.path}/opening-stocks/${draft.id}`, { lines: [{ productId: batched.id, unitId: shop.piece, qty: 1, unitCost: 1, batchNo: "B1" }] }),
      400,
      /expiry date is required/,
    );
    expectError(await user.post(`${shop.path}/opening-stocks/${draft.id}/post`), 400, /needs a line/);

    expectError(
      await user.post(`${shop.path}/opening-stocks`, { docDate: DAY, lines: [{ productId: service.id, unitId: shop.piece, qty: 1, unitCost: 1 }] }),
      400,
    );
  });

  test("a posted document cannot be edited or deleted", async () => {
    const user = newUser();
    const shop = await createShop(user);
    const product = await createProduct(user, shop);
    const posted = await postedOpeningStock(user, shop, [{ productId: product.id, unitId: shop.piece, qty: 1, unitCost: 1 }]);
    expectError(await user.patch(`${shop.path}/opening-stocks/${posted.id}`, { note: "x" }), 400);
    expectError(await user.del(`${shop.path}/opening-stocks/${posted.id}`), 400);
    expectError(await user.post(`${shop.path}/opening-stocks/${posted.id}/post`), 400);
  });
});

describe("purchase bill", () => {
  test("exclusive intra-state bill: tax split, lot cost, payment posted with the bill", async () => {
    const user = newUser();
    const shop = await createShop(user);
    const supplier = await createParty(user, shop, "suppliers");
    const product = await createProduct(user, shop);
    const bill = await createAndPost(user, shop, "purchase-bills", {
      supplierId: supplier.id,
      docDate: DAY,
      lines: [{ productId: product.id, unitId: shop.piece, qty: 10, rate: 100, discountAmount: 50, gstPercent: 18 }],
      payments: [{ mode: "cash", amount: 500 }],
    });
    assert.equal(bill.docNo, "PB/2026-27/0001");
    assert.equal(bill.supplyType, "intra");
    assert.equal(bill.taxableTotal, 950);
    assert.equal(bill.cgstTotal, 85.5);
    assert.equal(bill.sgstTotal, 85.5);
    assert.equal(bill.igstTotal, 0);
    assert.equal(bill.grandTotal, 1121);
    assert.equal(bill.lots.length, 1);
    assert.equal(bill.lots[0].qtyOnHand, 10);
    assert.equal(bill.lots[0].unitCost, 95);
    assert.equal(bill.lots[0].gstPercent, 18);
    assert.equal(bill.payments[0].status, "posted");
    assert.equal(bill.payments[0].docNo, "PAY/2026-27/0001");

    const payment = (amount: number) => ({ purchaseBillId: bill.id, docDate: DAY, mode: "upi", amount });
    expectError(await user.post(`${shop.path}/payments`, payment(700)), 400, /exceeds/);
    const first = expectStatus(await user.post(`${shop.path}/payments`, payment(600)), 201);
    expectError(await user.patch(`${shop.path}/payments/${first.id}`, { amount: 700 }), 400, /exceeds/);
    const second = expectStatus(await user.post(`${shop.path}/payments`, payment(100)), 201);
    expectStatus(await user.post(`${shop.path}/payments/${first.id}/post`), 200);
    expectError(await user.post(`${shop.path}/payments/${second.id}/post`), 400, /exceeds/);
    expectStatus(await user.patch(`${shop.path}/payments/${second.id}`, { amount: 21 }), 200);
    const paid = expectStatus(await user.post(`${shop.path}/payments/${second.id}/post`), 200);
    assert.equal(paid.due, 0);

    expectError(await user.patch(`${shop.path}/purchase-bills/${bill.id}`, { note: "x" }), 400);
    expectError(await user.del(`${shop.path}/purchase-bills/${bill.id}`), 400);
  });

  test("inclusive inter-state bill charges IGST", async () => {
    const user = newUser();
    const shop = await createShop(user);
    const supplier = await createParty(user, shop, "suppliers", { stateCode: "29", stateName: "Karnataka" });
    const product = await createProduct(user, shop);
    const bill = await createAndPost(user, shop, "purchase-bills", {
      supplierId: supplier.id,
      docDate: DAY,
      taxMode: "inclusive",
      lines: [{ productId: product.id, unitId: shop.piece, qty: 1, rate: 1180, gstPercent: 18 }],
    });
    assert.equal(bill.supplyType, "inter");
    assert.equal(bill.taxableTotal, 1000);
    assert.equal(bill.igstTotal, 180);
    assert.equal(bill.cgstTotal, 0);
    assert.equal(bill.grandTotal, 1180);
  });

  test("grand total rounds to the nearest rupee", async () => {
    const user = newUser();
    const shop = await createShop(user);
    const supplier = await createParty(user, shop, "suppliers");
    const product = await createProduct(user, shop, { gstPercent: 5 });
    const bill = await createAndPost(user, shop, "purchase-bills", {
      supplierId: supplier.id,
      docDate: DAY,
      lines: [{ productId: product.id, unitId: shop.piece, qty: 3, rate: 33.33 }],
    });
    assert.equal(bill.taxableTotal, 99.99);
    assert.equal(bill.cgstTotal + bill.sgstTotal, 5);
    assert.equal(bill.grandTotal, 105);
    assert.equal(bill.roundOff, 0.01);
  });

  test("draft payments above the total block the post; batch is required for batch products", async () => {
    const user = newUser();
    const shop = await createShop(user);
    const supplier = await createParty(user, shop, "suppliers");
    const product = await createProduct(user, shop, { gstPercent: 0 });
    const batched = await createProduct(user, shop, { trackBatch: true });
    const overpaid = expectStatus(
      await user.post(`${shop.path}/purchase-bills`, {
        supplierId: supplier.id,
        docDate: DAY,
        lines: [{ productId: product.id, unitId: shop.piece, qty: 1, rate: 100 }],
        payments: [{ mode: "cash", amount: 150 }],
      }),
      201,
    );
    expectError(await user.post(`${shop.path}/purchase-bills/${overpaid.id}/post`), 400, /exceeds/);

    expectError(
      await user.post(`${shop.path}/purchase-bills`, {
        supplierId: supplier.id,
        docDate: DAY,
        lines: [{ productId: batched.id, unitId: shop.piece, qty: 1, rate: 100 }],
      }),
      400,
      /batch number is required/,
    );
    expectError(
      await user.patch(`${shop.path}/purchase-bills/${overpaid.id}`, { lines: [{ productId: batched.id, unitId: shop.piece, qty: 1, rate: 100 }] }),
      400,
      /batch number is required/,
    );
  });

  test("a line that expires before the bill date is refused at draft save and when the date moves", async () => {
    const user = newUser();
    const shop = await createShop(user);
    const supplier = await createParty(user, shop, "suppliers");
    const product = await createProduct(user, shop, { name: "Cough Syrup", trackExpiry: true });
    const line = (expiryDate: string) => ({ productId: product.id, unitId: shop.piece, qty: 1, rate: 100, expiryDate });

    expectError(
      await user.post(`${shop.path}/purchase-bills`, { supplierId: supplier.id, docDate: DAY, lines: [line("2026-12-31"), line("2026-11-29")] }),
      400,
      /lines\[1\] \(Cough Syrup\): expiry date is before the bill date/,
    );
    const draft = expectStatus(await user.post(`${shop.path}/purchase-bills`, { supplierId: supplier.id, docDate: DAY, lines: [line(DAY)] }), 201);
    expectError(await user.patch(`${shop.path}/purchase-bills/${draft.id}`, { docDate: "2026-12-01" }), 400, /expiry date is before the bill date/);
    expectStatus(await user.post(`${shop.path}/purchase-bills/${draft.id}/post`), 200);
  });
});

describe("debit note", () => {
  test("goods return, price cut, and the value cap on the purchase line", async () => {
    const user = newUser();
    const shop = await createShop(user);
    const supplier = await createParty(user, shop, "suppliers");
    const product = await createProduct(user, shop);
    const bill = await createAndPost(user, shop, "purchase-bills", {
      supplierId: supplier.id,
      docDate: DAY,
      lines: [{ productId: product.id, unitId: shop.piece, qty: 10, rate: 100, discountAmount: 50, gstPercent: 18 }],
    });
    const lineId = bill.lines[0].id;
    const lotId = bill.lots[0].id;

    const ret = await createAndPost(user, shop, "debit-notes", { purchaseBillId: bill.id, docDate: DAY, lines: [{ purchaseLineId: lineId, qty: 4 }] });
    assert.equal(ret.lines[0].discountAmount, 20);
    assert.equal(ret.lines[0].taxableValue, 380);
    assert.equal(ret.lines[0].cgstAmount, 34.2);
    assert.equal(ret.grandTotal, 448);
    assert.equal(ret.roundOff, -0.4);
    assert.equal(ret.supplierName, supplier.name);
    assert.equal(await lotQty(user, shop, lotId), 6);

    expectError(
      await user.post(`${shop.path}/debit-notes`, { purchaseBillId: bill.id, docDate: DAY, lines: [{ purchaseLineId: lineId, qty: 7 }] }),
      400,
      /exceeds/,
    );

    expectError(await user.post(`${shop.path}/debit-notes`, { purchaseBillId: bill.id, docDate: DAY, lines: [{ purchaseLineId: lineId, qty: 0 }] }), 400, /amount is required/);
    expectError(
      await user.post(`${shop.path}/debit-notes`, { purchaseBillId: bill.id, docDate: DAY, lines: [{ purchaseLineId: lineId, qty: 1, amount: 1 }] }),
      400,
      /only for a price cut/,
    );

    const cut = await createAndPost(user, shop, "debit-notes", { purchaseBillId: bill.id, docDate: DAY, lines: [{ purchaseLineId: lineId, qty: 0, amount: 100 }] });
    assert.equal(cut.taxableTotal, 100);
    assert.equal(cut.cgstTotal + cut.sgstTotal, 18);
    assert.equal(await lotQty(user, shop, lotId), 6);

    // 380 returned + 100 cut = 480 of 950; 471 more would pass the line value.
    expectError(
      await user.post(`${shop.path}/debit-notes`, { purchaseBillId: bill.id, docDate: DAY, lines: [{ purchaseLineId: lineId, qty: 0, amount: 471 }] }),
      400,
      /exceeds the value left/,
    );
    await createAndPost(user, shop, "debit-notes", { purchaseBillId: bill.id, docDate: DAY, lines: [{ purchaseLineId: lineId, qty: 0, amount: 470 }] });
  });

  test("a free (rate 0) purchase line can be returned at zero value, but not price-cut", async () => {
    const user = newUser();
    const shop = await createShop(user);
    const supplier = await createParty(user, shop, "suppliers");
    const product = await createProduct(user, shop);
    const bill = await createAndPost(user, shop, "purchase-bills", {
      supplierId: supplier.id,
      docDate: DAY,
      lines: [
        { productId: product.id, unitId: shop.piece, qty: 10, rate: 50 },
        { productId: product.id, unitId: shop.piece, qty: 1, rate: 0 },
      ],
    });
    const freeLine = bill.lines.find((line: any) => line.rate === 0);
    const freeLot = bill.lots.find((lot: any) => lot.purchaseLineId === freeLine.id);
    assert.equal(freeLot.unitCost, 0);

    const ret = await createAndPost(user, shop, "debit-notes", { purchaseBillId: bill.id, docDate: DAY, lines: [{ purchaseLineId: freeLine.id, qty: 1 }] });
    assert.equal(ret.grandTotal, 0);
    assert.equal(await lotQty(user, shop, freeLot.id), 0);

    expectError(
      await user.post(`${shop.path}/debit-notes`, { purchaseBillId: bill.id, docDate: DAY, lines: [{ purchaseLineId: freeLine.id, qty: 0, amount: 10 }] }),
      400,
    );
  });
});

describe("supplier credit", () => {
  test("a debit note on a paid bill leaves credit, a later bill uses it, and a return on that bill restores it", async () => {
    const user = newUser();
    const shop = await createShop(user);
    const supplier = await createParty(user, shop, "suppliers");
    const product = await createProduct(user, shop, { gstPercent: 0 });
    const balance = async () => expectStatus(await user.get(`${shop.path}/supplier-balances/${supplier.id}`), 200);

    const billX = await createAndPost(user, shop, "purchase-bills", {
      supplierId: supplier.id,
      docDate: DAY,
      lines: [{ productId: product.id, unitId: shop.piece, qty: 1, rate: 1000 }],
      payments: [{ mode: "bank", amount: 1000 }],
    });
    await createAndPost(user, shop, "debit-notes", { purchaseBillId: billX.id, docDate: DAY, lines: [{ purchaseLineId: billX.lines[0].id, qty: 1 }] });
    let state = await balance();
    assert.equal(state.balance, -1000);
    assert.equal(state.unappliedCredit, 1000);

    const tooMuch = expectStatus(
      await user.post(`${shop.path}/purchase-bills`, {
        supplierId: supplier.id,
        docDate: DAY,
        creditToApply: 1500,
        lines: [{ productId: product.id, unitId: shop.piece, qty: 5, rate: 1000 }],
      }),
      201,
    );
    expectError(await user.post(`${shop.path}/purchase-bills/${tooMuch.id}/post`), 400, /credit is not available/);

    const billY = await createAndPost(user, shop, "purchase-bills", {
      supplierId: supplier.id,
      docDate: DAY,
      creditToApply: 600,
      lines: [{ productId: product.id, unitId: shop.piece, qty: 1, rate: 600 }],
    });
    state = await balance();
    assert.equal(state.balance, -400);
    assert.equal(state.unappliedCredit, 400);
    assert.equal(state.bills.find((bill: any) => bill.id === billY.id).due, 0);

    await createAndPost(user, shop, "debit-notes", { purchaseBillId: billY.id, docDate: DAY, lines: [{ purchaseLineId: billY.lines[0].id, qty: 1 }] });
    state = await balance();
    assert.equal(state.balance, -1000);
    assert.equal(state.unappliedCredit, 1000, "credit used on bill Y must come back when bill Y is returned");
  });
});
