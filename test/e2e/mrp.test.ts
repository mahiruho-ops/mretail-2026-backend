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

const sum = (values: number[]) => Math.round(values.reduce((total, value) => total + value * 100, 0)) / 100;

async function boxUnit(user: Client, shop: Shop): Promise<string> {
  const unit = expectStatus(await user.post(`${shop.path}/units`, { name: "box of 12", code: "BOX12", baseUnitId: shop.piece, factor: 12 }), 201);
  return unit.id;
}

function purchase(supplierId: string, lines: Array<Record<string, unknown>>, extra: Record<string, unknown> = {}) {
  return { supplierId, docDate: DAY, taxMode: "exclusive", lines, ...extra };
}

describe("service price", () => {
  test("services carry an editable default price; physical products refuse it", async () => {
    const user = newUser();
    const shop = await createShop(user);
    const customer = await createParty(user, shop, "customers");
    const service = await createProduct(user, shop, { type: "service", hsn: "999721", gstPercent: 18, servicePrice: 250 });
    assert.equal(service.servicePrice, 250);
    assert.equal(service.nextLotMrp, null);

    expectError(await user.post(`${shop.path}/products`, { type: "physical", name: "Soap", sku: "SOAP-1", unitId: shop.piece, hsn: "3401", gstPercent: 18, servicePrice: 10 }), 400, /servicePrice is only allowed on service products/);
    expectError(await user.post(`${shop.path}/products`, { type: "service", name: "Facial", sku: "FAC-1", unitId: shop.piece, hsn: "999722", gstPercent: 18, servicePrice: 1.234 }), 400, /at most 2 decimal/);
    const physical = await createProduct(user, shop);
    assert.equal(physical.servicePrice, null);
    expectError(await user.patch(`${shop.path}/products/${physical.id}`, { servicePrice: 5 }), 400, /servicePrice is only allowed on service products/);

    await createAndPost(user, shop, "sale-invoices", {
      customerId: customer.id,
      docDate: DAY,
      lines: [{ productId: service.id, unitId: shop.piece, qty: 1, rate: 250 }],
    });
    const repriced = expectStatus(await user.patch(`${shop.path}/products/${service.id}`, { servicePrice: 300 }), 200);
    assert.equal(repriced.usedOnDocs, true);
    assert.equal(repriced.servicePrice, 300);
    assert.equal(expectStatus(await user.patch(`${shop.path}/products/${service.id}`, { servicePrice: null }), 200).servicePrice, null);
    expectStatus(await user.patch(`${shop.path}/products/${service.id}`, { servicePrice: 300 }), 200);

    const unused = await createProduct(user, shop, { type: "service", hsn: "999722", gstPercent: 18, servicePrice: 100 });
    const converted = expectStatus(await user.patch(`${shop.path}/products/${unused.id}`, { type: "physical" }), 200);
    assert.equal(converted.type, "physical");
    assert.equal(converted.servicePrice, null);
    expectError(await user.patch(`${shop.path}/products/${converted.id}`, { type: "service", servicePrice: -1 }), 400, /servicePrice must be zero or greater/);

    assert.equal(expectStatus(await user.get(`${shop.path}/products/${service.id}`), 200).servicePrice, 300);
    const listed = expectStatus(await user.get(`${shop.path}/products?type=service`), 200);
    assert.equal(listed.items.find((item: any) => item.id === service.id).servicePrice, 300);
  });
});

describe("lot MRP", () => {
  test("opening stock keeps MRP per line unit and per base unit, and sales cannot cross it", async () => {
    const user = newUser();
    const shop = await createShop(user);
    const box = await boxUnit(user, shop);
    const customer = await createParty(user, shop, "customers");
    const product = await createProduct(user, shop, { gstPercent: 12 });
    const loose = await createProduct(user, shop, { unitId: shop.kg, hsn: "1006", gstPercent: 5 });

    expectError(
      await user.post(`${shop.path}/opening-stocks`, { docDate: DAY, lines: [{ productId: product.id, unitId: shop.piece, qty: 1, unitCost: 60, mrp: 50 }] }),
      400,
      /Line 1 \(.+\): unit cost \(60\.00\) exceeds MRP \(50\.00\)/,
    );
    const opening = await postedOpeningStock(user, shop, [
      { productId: product.id, unitId: box, qty: 1, unitCost: 80, mrp: 100 },
      { productId: loose.id, unitId: shop.kg, qty: 10, unitCost: 40, mrp: null },
    ]);
    assert.equal(opening.lines[0].mrp, 100);
    assert.equal(opening.lines[1].mrp, null);
    const packLot = opening.lots.find((lot: any) => lot.productId === product.id);
    assert.equal(packLot.mrp, 8.3333);
    assert.equal(opening.lots.find((lot: any) => lot.productId === loose.id).mrp, null);

    const lots = expectStatus(await user.get(`${shop.path}/stock/lots?productId=${product.id}`), 200);
    assert.equal(lots.items[0].mrp, 8.3333);
    assert.equal(expectStatus(await user.get(`${shop.path}/products/${product.id}?asOfDate=${DAY}`), 200).nextLotMrp, 8.3333);
    assert.equal(expectStatus(await user.get(`${shop.path}/products/${loose.id}?asOfDate=${DAY}`), 200).nextLotMrp, null);

    const sale = (rate: number, extra: Record<string, unknown> = {}) => ({
      customerId: customer.id,
      docDate: DAY,
      lines: [{ productId: product.id, unitId: box, qty: 1, rate }],
      ...extra,
    });
    const atMrp = expectStatus(await user.post(`${shop.path}/sale-invoices`, sale(100)), 201);
    assert.equal(atMrp.taxMode, "inclusive");
    assert.equal(atMrp.lines[0].mrp, 100);
    assert.equal(atMrp.lines[0].lineTotal, 100);
    expectError(
      await user.post(`${shop.path}/sale-invoices`, sale(100.01)),
      400,
      /Line 1 \(.+\): selling total including GST \(100\.01\) exceeds MRP cap \(100\.00, MRP 100\.00\/unit\)/,
    );
    expectError(await user.patch(`${shop.path}/sale-invoices/${atMrp.id}`, { taxMode: "exclusive" }), 400, /\(112\.00\) exceeds MRP cap \(100\.00/);
    expectError(await user.patch(`${shop.path}/sale-invoices/${atMrp.id}`, { saleType: "wholesale" }), 400, /exceeds MRP cap/);
    const wholesale = expectStatus(await user.post(`${shop.path}/sale-invoices`, sale(89, { saleType: "wholesale" })), 201);
    assert.equal(wholesale.taxMode, "exclusive");
    assert.equal(wholesale.lines[0].lineTotal, 99.68);
    expectError(await user.post(`${shop.path}/sale-invoices`, sale(90, { saleType: "wholesale" })), 400, /\(100\.80\) exceeds MRP cap/);

    const discounted = expectStatus(await user.post(`${shop.path}/sale-invoices`, sale(110, { discountAmount: 10 })), 201);
    assert.equal(discounted.lines[0].billDiscountShare, 10);
    assert.equal(discounted.lines[0].lineTotal, 100);
    expectError(await user.patch(`${shop.path}/sale-invoices/${discounted.id}`, { discountAmount: 5 }), 400, /\(105\.00\) exceeds MRP cap/);

    const anyRate = expectStatus(
      await user.post(`${shop.path}/sale-invoices`, { customerId: customer.id, docDate: DAY, lines: [{ productId: loose.id, unitId: shop.kg, qty: 1, rate: 9999 }] }),
      201,
    );
    assert.equal(anyRate.lines[0].mrp, null);

    const posted = expectStatus(await user.post(`${shop.path}/sale-invoices/${atMrp.id}/post`), 200);
    assert.equal(posted.lines[0].mrp, 100);
    const print = expectStatus(await user.get(`${shop.path}/sale-invoices/${posted.id}/print`), 200);
    assert.equal(print.lines[0].mrp, 100);
    assert.equal(print.discountAmount, 0);
  });

  test("purchase lines are capped at qty * MRP after both discounts and GST, and lots keep the MRP", async () => {
    const user = newUser();
    const shop = await createShop(user);
    const supplier = await createParty(user, shop, "suppliers");
    const product = await createProduct(user, shop, { gstPercent: 12 });
    const line = (extra: Record<string, unknown>) => ({ productId: product.id, unitId: shop.piece, qty: 10, rate: 100, ...extra });

    expectError(
      await user.post(`${shop.path}/purchase-bills`, purchase(supplier.id, [line({ mrp: 110 })])),
      400,
      /Line 1 \(.+\): purchase total including GST \(1120\.00\) exceeds MRP cap \(1100\.00, MRP 110\.00\/unit\)/,
    );
    expectStatus(await user.post(`${shop.path}/purchase-bills`, purchase(supplier.id, [line({ mrp: 112 })])), 201);
    expectStatus(await user.post(`${shop.path}/purchase-bills`, purchase(supplier.id, [line({ mrp: null })])), 201);

    const inclusive = expectStatus(await user.post(`${shop.path}/purchase-bills`, purchase(supplier.id, [line({ rate: 110, mrp: 110 })], { taxMode: "inclusive" })), 201);
    assert.equal(inclusive.lines[0].lineTotal, 1100);
    expectError(await user.patch(`${shop.path}/purchase-bills/${inclusive.id}`, { taxMode: "exclusive" }), 400, /\(1232\.00\) exceeds MRP cap/);

    const discounted = expectStatus(await user.post(`${shop.path}/purchase-bills`, purchase(supplier.id, [line({ mrp: 110 })], { discountAmount: 30 })), 201);
    assert.equal(discounted.discountAmount, 30);
    assert.equal(discounted.lines[0].billDiscountShare, 30);
    assert.equal(discounted.lines[0].mrp, 110);
    assert.equal(discounted.lines[0].lineTotal, 1086.4);
    expectError(await user.patch(`${shop.path}/purchase-bills/${discounted.id}`, { discountAmount: 10 }), 400, /\(1108\.80\) exceeds MRP cap/);
    expectStatus(await user.patch(`${shop.path}/purchase-bills/${discounted.id}`, { discountAmount: 50 }), 200);
    const posted = expectStatus(await user.post(`${shop.path}/purchase-bills/${discounted.id}/post`), 200);
    assert.equal(posted.lots[0].mrp, 110);
    assert.equal(posted.lots[0].unitCost, 95);
  });

  test("a re-pick at post skips lots whose MRP is below the line and answers 409 when none fit", async () => {
    const user = newUser();
    const shop = await createShop(user);
    const customer = await createParty(user, shop, "customers");
    const stock = async (secondMrp: number) => {
      const product = await createProduct(user, shop);
      const opening = await postedOpeningStock(user, shop, [
        { productId: product.id, unitId: shop.piece, qty: 1, unitCost: 10, mrp: 200, expiryDate: "2027-01-31" },
        { productId: product.id, unitId: shop.piece, qty: 5, unitCost: 10, mrp: secondMrp, expiryDate: "2027-06-30" },
      ]);
      const second = opening.lots.find((lot: any) => lot.qtyOnHand === 5);
      return { product, second };
    };
    const twoDrafts = async (productId: string) => {
      const body = { customerId: customer.id, docDate: DAY, lines: [{ productId, unitId: shop.piece, qty: 1, rate: 150 }] };
      const first = expectStatus(await user.post(`${shop.path}/sale-invoices`, body), 201);
      const second = expectStatus(await user.post(`${shop.path}/sale-invoices`, body), 201);
      assert.equal(first.lines[0].lotId, second.lines[0].lotId);
      expectStatus(await user.post(`${shop.path}/sale-invoices/${first.id}/post`), 200);
      return second;
    };

    const cheap = await stock(50);
    assert.equal(expectStatus(await user.get(`${shop.path}/products/${cheap.product.id}?asOfDate=${DAY}`), 200).nextLotMrp, 200);
    const blocked = await twoDrafts(cheap.product.id);
    expectError(await user.post(`${shop.path}/sale-invoices/${blocked.id}/post`), 409, /lower MRP/);
    assert.equal(expectStatus(await user.get(`${shop.path}/sale-invoices/${blocked.id}`), 200).status, "draft");

    const fair = await stock(200);
    const moved = await twoDrafts(fair.product.id);
    const posted = expectStatus(await user.post(`${shop.path}/sale-invoices/${moved.id}/post`), 200);
    assert.equal(posted.lines[0].lotId, fair.second.id);
    assert.equal(posted.lines[0].mrp, 200);
  });
});

describe("bill discount", () => {
  test("purchase bills split the discount to the paisa, skip free lines, and cost lots after it", async () => {
    const user = newUser();
    const shop = await createShop(user);
    const supplier = await createParty(user, shop, "suppliers");
    const product = await createProduct(user, shop, { gstPercent: 12 });
    const line = (rate: number) => ({ productId: product.id, unitId: shop.piece, qty: 1, rate, mrp: 200 });
    const lines = [line(100), line(0), line(100), line(100)];

    expectError(
      await user.post(`${shop.path}/purchase-bills`, purchase(supplier.id, lines, { discountAmount: 301 })),
      400,
      /bill discountAmount \(301\.00\) cannot exceed subtotal after line discounts \(300\.00\)/,
    );
    const bill = expectStatus(await user.post(`${shop.path}/purchase-bills`, purchase(supplier.id, lines, { discountAmount: 100 })), 201);
    assert.deepEqual(bill.lines.map((item: any) => item.billDiscountShare), [33.33, 0, 33.34, 33.33]);
    assert.deepEqual(bill.lines.map((item: any) => item.taxableValue), [66.67, 0, 66.66, 66.67]);
    assert.equal(sum(bill.lines.map((item: any) => item.billDiscountShare)), 100);
    assert.equal(bill.taxableTotal, sum(bill.lines.map((item: any) => item.taxableValue)));
    assert.equal(sum([bill.cgstTotal, bill.sgstTotal]), sum(bill.lines.map((item: any) => item.cgstAmount + item.sgstAmount)));
    assert.equal(Math.round((bill.grandTotal - bill.roundOff) * 100) / 100, sum(bill.lines.map((item: any) => item.lineTotal)));

    expectError(await user.patch(`${shop.path}/purchase-bills/${bill.id}`, { discountAmount: 400 }), 400, /cannot exceed subtotal/);
    expectError(await user.patch(`${shop.path}/purchase-bills/${bill.id}`, { lines: [line(50)] }), 400, /bill discountAmount \(100\.00\) cannot exceed subtotal after line discounts \(50\.00\)/);

    const posted = expectStatus(await user.post(`${shop.path}/purchase-bills/${bill.id}/post`), 200);
    const costs = posted.lines.map((item: any) => posted.lots.find((lot: any) => lot.purchaseLineId === item.id).unitCost);
    assert.deepEqual(costs, [66.67, 0, 66.66, 66.67]);

    const print = expectStatus(await user.get(`${shop.path}/purchase-bills/${posted.id}/print`), 200);
    assert.equal(print.discountAmount, 100);
    assert.deepEqual(print.lines.map((item: any) => item.billDiscountShare), [33.33, 0, 33.34, 33.33]);
    assert.equal(print.lines[0].mrp, 200);
  });

  test("sale invoices split the discount across mixed GST rates in both tax modes", async () => {
    const user = newUser();
    const shop = await createShop(user);
    const customer = await createParty(user, shop, "customers");
    const five = await createProduct(user, shop, { gstPercent: 5, hsn: "1905" });
    const eighteen = await createProduct(user, shop, { gstPercent: 18, hsn: "3401" });
    await postedOpeningStock(user, shop, [
      { productId: five.id, unitId: shop.piece, qty: 10, unitCost: 10 },
      { productId: eighteen.id, unitId: shop.piece, qty: 10, unitCost: 10 },
    ]);
    const body = (rates: [number, number], extra: Record<string, unknown>) => ({
      customerId: customer.id,
      docDate: DAY,
      lines: [
        { productId: five.id, unitId: shop.piece, qty: 1, rate: rates[0] },
        { productId: eighteen.id, unitId: shop.piece, qty: 1, rate: rates[1] },
      ],
      ...extra,
    });

    const inclusive = expectStatus(await user.post(`${shop.path}/sale-invoices`, body([105, 118], { discountAmount: 22.3 })), 201);
    assert.equal(inclusive.discountAmount, 22.3);
    assert.deepEqual(inclusive.lines.map((line: any) => line.billDiscountShare), [10.5, 11.8]);
    assert.deepEqual(inclusive.lines.map((line: any) => line.taxableValue), [90, 90]);
    assert.deepEqual(inclusive.lines.map((line: any) => line.lineTotal), [94.5, 106.2]);
    assert.equal(inclusive.taxableTotal, 180);
    assert.equal(inclusive.grandTotal, 201);
    assert.equal(inclusive.roundOff, 0.3);

    const exclusive = expectStatus(await user.post(`${shop.path}/sale-invoices`, body([100, 100], { saleType: "wholesale", discountAmount: 20 })), 201);
    assert.equal(exclusive.taxMode, "exclusive");
    assert.deepEqual(exclusive.lines.map((line: any) => line.billDiscountShare), [10, 10]);
    assert.deepEqual(exclusive.lines.map((line: any) => line.taxableValue), [90, 90]);
    assert.deepEqual(exclusive.lines.map((line: any) => line.lineTotal), [94.5, 106.2]);

    expectError(await user.post(`${shop.path}/sale-invoices`, body([100, 100], { discountAmount: 200.01 })), 400, /cannot exceed subtotal after line discounts \(200\.00\)/);
    expectError(await user.patch(`${shop.path}/sale-invoices/${exclusive.id}`, { discountAmount: 500 }), 400, /cannot exceed subtotal/);
    const cleared = expectStatus(await user.patch(`${shop.path}/sale-invoices/${exclusive.id}`, { discountAmount: 0 }), 200);
    assert.deepEqual(cleared.lines.map((line: any) => line.billDiscountShare), [0, 0]);
    assert.equal(cleared.taxableTotal, 200);
  });

  test("credit and debit notes return the bill-discounted value, in parts or in full", async () => {
    const user = newUser();
    const shop = await createShop(user);
    const customer = await createParty(user, shop, "customers");
    const supplier = await createParty(user, shop, "suppliers");
    const product = await createProduct(user, shop, { gstPercent: 12 });

    const bill = await createAndPost(
      user,
      shop,
      "purchase-bills",
      purchase(supplier.id, [{ productId: product.id, unitId: shop.piece, qty: 3, rate: 100, mrp: 150 }], { discountAmount: 10 }),
    );
    assert.equal(bill.lines[0].taxableValue, 290);
    const debit = await createAndPost(user, shop, "debit-notes", {
      purchaseBillId: bill.id,
      docDate: DAY,
      lines: [{ purchaseLineId: bill.lines[0].id, qty: 1 }],
    });
    assert.equal(debit.lines[0].discountAmount, 3.33);
    assert.equal(debit.lines[0].taxableValue, 96.67);
    const debitPrint = expectStatus(await user.get(`${shop.path}/debit-notes/${debit.id}/print`), 200);
    assert.equal(debitPrint.discountAmount, 0);
    assert.equal(debitPrint.lines[0].billDiscountShare, 0);
    assert.equal(debitPrint.lines[0].mrp, 150);
    const debitRest = await createAndPost(user, shop, "debit-notes", {
      purchaseBillId: bill.id,
      docDate: DAY,
      lines: [{ purchaseLineId: bill.lines[0].id, qty: 2 }],
    });
    assert.equal(sum([debit.lines[0].taxableValue, debitRest.lines[0].taxableValue]), 290);

    await postedOpeningStock(user, shop, [{ productId: product.id, unitId: shop.piece, qty: 10, unitCost: 50, mrp: 150 }]);
    const sale = await createAndPost(user, shop, "sale-invoices", {
      customerId: customer.id,
      docDate: DAY,
      discountAmount: 10,
      lines: [{ productId: product.id, unitId: shop.piece, qty: 3, rate: 100 }],
    });
    assert.equal(sale.lines[0].billDiscountShare, 10);
    assert.equal(sale.lines[0].lineTotal, 290);
    const salePrint = expectStatus(await user.get(`${shop.path}/sale-invoices/${sale.id}/print`), 200);
    assert.equal(salePrint.discountAmount, 10);
    assert.equal(salePrint.lines[0].billDiscountShare, 10);
    assert.equal(salePrint.lines[0].mrp, 150);

    const part = await createAndPost(user, shop, "credit-notes", { saleInvoiceId: sale.id, docDate: DAY, lines: [{ saleLineId: sale.lines[0].id, qty: 1 }] });
    assert.equal(part.lines[0].lineTotal, 96.67);
    const rest = await createAndPost(user, shop, "credit-notes", { saleInvoiceId: sale.id, docDate: DAY, lines: [{ saleLineId: sale.lines[0].id, qty: 2 }] });
    assert.equal(rest.lines[0].lineTotal, 193.33);
    assert.equal(sum([part.lines[0].lineTotal, rest.lines[0].lineTotal]), 290);
    const notePrint = expectStatus(await user.get(`${shop.path}/credit-notes/${part.id}/print`), 200);
    assert.equal(notePrint.discountAmount, 0);
    assert.equal(notePrint.lines[0].billDiscountShare, 0);
    assert.equal(notePrint.lines[0].mrp, 150);
  });
});
