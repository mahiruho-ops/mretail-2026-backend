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
  newUser,
  postedOpeningStock,
} from "./helpers.ts";

const FY = "2026-27";

async function stocked() {
  const user = newUser();
  const shop = await createShop(user);
  const product = await createProduct(user, shop, { hsn: "30049099", gstPercent: 12 });
  const opening = await postedOpeningStock(user, shop, [
    { productId: product.id, unitId: shop.piece, qty: 3, unitCost: 50, expiryDate: "2026-11-25" },
    { productId: product.id, unitId: shop.piece, qty: 5, unitCost: 50, expiryDate: "2026-12-10" },
  ]);
  return { user, shop, product, opening };
}

function cashSale(shop: { cashCustomerId: string; piece: string }, productId: string, extra: Record<string, unknown> = {}) {
  return {
    customerId: shop.cashCustomerId,
    docDate: DAY,
    lines: [{ productId, unitId: shop.piece, qty: 2, rate: 112 }],
    receipts: [{ mode: "cash", amount: 224 }],
    ...extra,
  };
}

describe("document series", () => {
  test("the owner can change a prefix until the first document of that year posts, and posts use it", async () => {
    const { user, shop, product } = await stocked();
    const list = expectStatus(await user.get(`${shop.path}/document-series?fy=${FY}`), 200);
    assert.equal(list.fy, FY);
    assert.deepEqual(
      list.items.find((item: any) => item.docType === "sale_invoice"),
      { docType: "sale_invoice", fy: FY, prefix: "INV", nextNumber: 1, nextDocNo: `INV/${FY}/0001`, editable: true },
    );
    const opening = list.items.find((item: any) => item.docType === "opening_stock");
    assert.equal(opening.nextNumber, 2);
    assert.equal(opening.editable, false);

    expectError(await user.patch(`${shop.path}/document-series/opening_stock`, { prefix: "OP", fy: FY }), 400, /already posted/);
    expectError(await user.patch(`${shop.path}/document-series/sale_invoice`, { prefix: "TOOLONG", fy: FY }), 400, /1 to 3/);
    expectError(await user.patch(`${shop.path}/document-series/sale_invoice`, { prefix: "A/B", fy: FY }), 400, /1 to 3/);
    expectError(await user.patch(`${shop.path}/document-series/sale_invoice`, { prefix: "RCT", fy: FY }), 409, /already used by receipt/);
    expectError(await user.patch(`${shop.path}/document-series/invoice`, { prefix: "S" }), 400, /docType must be one of/);
    expectError(await user.patch(`${shop.path}/document-series/sale_invoice`, { prefix: "S", fy: "2026-28" }), 400, /fy must be one financial year, like 2026-27/);
    expectError(await user.patch(`${shop.path}/document-series/sale_invoice`, { prefix: "S", start: 5 }), 400, /unknown field start/);
    expectError(await newUser().get(`${shop.path}/document-series`), 404);

    const changed = expectStatus(await user.patch(`${shop.path}/document-series/sale_invoice`, { prefix: "bil", fy: FY }), 200);
    assert.equal(changed.prefix, "BIL");
    assert.equal(changed.nextDocNo, `BIL/${FY}/0001`);

    const posted = await createAndPost(user, shop, "sale-invoices", cashSale(shop, product.id));
    assert.equal(posted.docNo, `BIL/${FY}/0001`);
    assert.equal(posted.receipts[0].docNo, `RCT/${FY}/0001`);
    expectError(await user.patch(`${shop.path}/document-series/sale_invoice`, { prefix: "INV", fy: FY }), 400, /already posted/);

    const next = expectStatus(await user.get(`${shop.path}/document-series?fy=2027-28`), 200);
    const nextSale = next.items.find((item: any) => item.docType === "sale_invoice");
    assert.equal(nextSale.prefix, "BIL");
    assert.equal(nextSale.nextNumber, 1);
    expectStatus(await user.patch(`${shop.path}/document-series/credit_note`, { prefix: "CR", fy: "2027-28" }), 200);
    const current = expectStatus(await user.get(`${shop.path}/document-series?fy=${FY}`), 200);
    assert.equal(current.items.find((item: any) => item.docType === "credit_note").prefix, "CN");
  });
});

describe("product read extras", () => {
  test("products show usedOnDocs and a stock summary, and search HSN and filter GST", async () => {
    const { user, shop, product } = await stocked();
    const fresh = await createProduct(user, shop, { gstPercent: 5, hsn: "1905" });
    const service = await createProduct(user, shop, { type: "service", gstPercent: 18, hsn: "998599" });

    const used = expectStatus(await user.get(`${shop.path}/products/${product.id}?asOfDate=${DAY}`), 200);
    assert.equal(used.usedOnDocs, true);
    assert.equal(used.qtyOnHand, 8);
    assert.equal(used.sellableQty, 5);
    assert.equal(used.lotCount, 2);
    assert.equal(used.hasExpiredLot, true);
    assert.equal(used.hasExpiringSoonLot, true);
    const later = expectStatus(await user.get(`${shop.path}/products/${product.id}?asOfDate=${DAY}&expiringWithinDays=5`), 200);
    assert.equal(later.hasExpiringSoonLot, false);

    const created = expectStatus(await user.get(`${shop.path}/products/${fresh.id}`), 200);
    assert.equal(fresh.usedOnDocs, false);
    assert.equal(created.qtyOnHand, 0);
    assert.equal(created.hasExpiredLot, false);
    const svc = expectStatus(await user.get(`${shop.path}/products/${service.id}`), 200);
    assert.equal(svc.qtyOnHand, null);
    assert.equal(svc.hasExpiredLot, null);

    const draftUse = expectStatus(
      await user.post(`${shop.path}/opening-stocks`, { docDate: DAY, lines: [{ productId: fresh.id, unitId: shop.piece, qty: 1, unitCost: 1 }] }),
      201,
    );
    assert.ok(draftUse.id);
    assert.equal(expectStatus(await user.get(`${shop.path}/products/${fresh.id}`), 200).usedOnDocs, true);

    const byHsn = expectStatus(await user.get(`${shop.path}/products?search=3004909`), 200);
    assert.deepEqual(byHsn.items.map((item: any) => item.id), [product.id]);
    const byGst = expectStatus(await user.get(`${shop.path}/products?gstPercent=5`), 200);
    assert.deepEqual(byGst.items.map((item: any) => item.id), [fresh.id]);
    assert.equal(byGst.total, 1);
    const listed = expectStatus(await user.get(`${shop.path}/products?asOfDate=${DAY}`), 200);
    assert.equal(listed.items.find((item: any) => item.id === product.id).sellableQty, 5);
    expectError(await user.get(`${shop.path}/products?gstPercent=7`), 400, /gstPercent/);
    expectError(await user.get(`${shop.path}/products?asOfDate=2026-13-01`), 400, /asOfDate/);
  });
});

describe("cash same-day credit", () => {
  test("the cash customer balance shows credit from credit notes dated that day, less credit already used", async () => {
    const { user, shop, product } = await stocked();
    const sale = await createAndPost(user, shop, "sale-invoices", cashSale(shop, product.id));
    await createAndPost(user, shop, "credit-notes", { saleInvoiceId: sale.id, docDate: DAY, lines: [{ saleLineId: sale.lines[0].id, qty: 1 }] });

    const today = expectStatus(await user.get(`${shop.path}/customer-balances/${shop.cashCustomerId}?asOfDate=${DAY}`), 200);
    assert.equal(today.asOfDate, DAY);
    assert.equal(today.sameDayCreditAvailable, 112);
    const tomorrow = expectStatus(await user.get(`${shop.path}/customer-balances/${shop.cashCustomerId}?asOfDate=2026-12-01`), 200);
    assert.equal(tomorrow.sameDayCreditAvailable, 0);

    await createAndPost(user, shop, "sale-invoices", cashSale(shop, product.id, { creditToApply: 100, receipts: [{ mode: "cash", amount: 124 }] }));
    const after = expectStatus(await user.get(`${shop.path}/customer-balances/${shop.cashCustomerId}?asOfDate=${DAY}`), 200);
    assert.equal(after.sameDayCreditAvailable, 12);

    const named = await createParty(user, shop, "customers");
    assert.equal(expectStatus(await user.get(`${shop.path}/customer-balances/${named.id}`), 200).sameDayCreditAvailable, null);
    expectError(await user.get(`${shop.path}/customer-balances/${named.id}?asOfDate=30-11-2026`), 400, /asOfDate/);
  });
});

describe("sale and purchase list filters", () => {
  test("lists search by number or party, filter by type, supplier and dates, and show due and supply type", async () => {
    const { user, shop, product } = await stocked();
    const ravi = await createParty(user, shop, "customers", { name: "Ravi Traders" });
    const credit = await createAndPost(user, shop, "sale-invoices", {
      customerId: ravi.id,
      docDate: DAY,
      saleType: "wholesale",
      lines: [{ productId: product.id, unitId: shop.piece, qty: 1, rate: 100 }],
      receipts: [{ mode: "cash", amount: 50 }],
    });
    const cash = await createAndPost(user, shop, "sale-invoices", cashSale(shop, product.id, { docDate: "2026-12-01", receipts: [{ mode: "cash", amount: 224, docDate: "2026-12-01" }] }));
    const draft = expectStatus(await user.post(`${shop.path}/sale-invoices`, { customerId: ravi.id, docDate: DAY }), 201);

    const byName = expectStatus(await user.get(`${shop.path}/sale-invoices?search=ravi`), 200);
    assert.deepEqual(byName.items.map((item: any) => item.id).sort(), [credit.id, draft.id].sort());
    const byNo = expectStatus(await user.get(`${shop.path}/sale-invoices?search=${encodeURIComponent(cash.docNo)}`), 200);
    assert.deepEqual(byNo.items.map((item: any) => item.id), [cash.id]);
    const wholesale = expectStatus(await user.get(`${shop.path}/sale-invoices?saleType=wholesale`), 200);
    assert.deepEqual(wholesale.items.map((item: any) => item.id), [credit.id]);
    const december = expectStatus(await user.get(`${shop.path}/sale-invoices?fromDate=2026-12-01&toDate=2026-12-31`), 200);
    assert.deepEqual(december.items.map((item: any) => item.id), [cash.id]);
    const all = expectStatus(await user.get(`${shop.path}/sale-invoices`), 200);
    const row = (id: string) => all.items.find((item: any) => item.id === id);
    assert.equal(row(credit.id).due, 62);
    assert.equal(row(credit.id).supplyType, "intra");
    assert.equal(row(cash.id).due, 0);
    assert.equal(row(draft.id).due, null);
    assert.equal(row(draft.id).supplyType, null);
    expectError(await user.get(`${shop.path}/sale-invoices?fromDate=2026-12-02&toDate=2026-12-01`), 400, /fromDate/);
    expectError(await user.get(`${shop.path}/sale-invoices?saleType=bulk`), 400);

    const karnataka = await createParty(user, shop, "suppliers", { name: "Karnataka Pharma", stateCode: "29", stateName: "Karnataka" });
    const local = await createParty(user, shop, "suppliers", { name: "Pune Agencies" });
    const line = { productId: product.id, unitId: shop.piece, qty: 10, rate: 100 };
    const inter = await createAndPost(user, shop, "purchase-bills", { supplierId: karnataka.id, docDate: DAY, lines: [line], payments: [{ mode: "bank", amount: 120 }] });
    const intra = await createAndPost(user, shop, "purchase-bills", { supplierId: local.id, docDate: "2026-12-01", lines: [line] });

    const bySupplier = expectStatus(await user.get(`${shop.path}/purchase-bills?supplierId=${karnataka.id}`), 200);
    assert.deepEqual(bySupplier.items.map((item: any) => item.id), [inter.id]);
    assert.equal(bySupplier.items[0].due, 1000);
    assert.equal(bySupplier.items[0].supplyType, "inter");
    const byText = expectStatus(await user.get(`${shop.path}/purchase-bills?search=pune`), 200);
    assert.deepEqual(byText.items.map((item: any) => item.id), [intra.id]);
    const byDate = expectStatus(await user.get(`${shop.path}/purchase-bills?toDate=${DAY}`), 200);
    assert.deepEqual(byDate.items.map((item: any) => item.id), [inter.id]);
    expectError(await user.get(`${shop.path}/purchase-bills?supplierId=abc`), 400);
  });
});

describe("stock lot expiry and source", () => {
  test("lots filter by expiry status and name the document they came from", async () => {
    const { user, shop, product, opening } = await stocked();
    const supplier = await createParty(user, shop, "suppliers");
    const bill = await createAndPost(user, shop, "purchase-bills", {
      supplierId: supplier.id,
      docDate: DAY,
      lines: [{ productId: product.id, unitId: shop.piece, qty: 4, rate: 60 }],
    });

    const all = expectStatus(await user.get(`${shop.path}/stock/lots?asOfDate=${DAY}`), 200);
    assert.deepEqual(
      all.items.map((lot: any) => [lot.expiryDate, lot.expiryStatus, lot.sourceType, lot.sourceDocNo, lot.sourceDocDate]),
      [
        ["2026-11-25", "expired", "opening_stock", opening.docNo, DAY],
        ["2026-12-10", "expiring_soon", "opening_stock", opening.docNo, DAY],
        [null, "valid", "purchase_bill", bill.docNo, DAY],
      ],
    );
    assert.equal(all.items[2].sourceId, bill.id);
    const expired = expectStatus(await user.get(`${shop.path}/stock/lots?asOfDate=${DAY}&expiryStatus=expired`), 200);
    assert.equal(expired.total, 1);
    const soon = expectStatus(await user.get(`${shop.path}/stock/lots?asOfDate=${DAY}&expiryStatus=expiring_soon&expiringWithinDays=5`), 200);
    assert.equal(soon.total, 0);
    const valid = expectStatus(await user.get(`${shop.path}/stock/lots?asOfDate=${DAY}&expiryStatus=valid&expiringWithinDays=5`), 200);
    assert.equal(valid.total, 2);
    expectError(await user.get(`${shop.path}/stock/lots?expiryStatus=old`), 400, /expiryStatus/);
    expectError(await user.get(`${shop.path}/stock/lots?expiringWithinDays=0`), 400, /expiringWithinDays/);
  });
});

describe("dashboard", () => {
  test("dashboard sums the period, balances, GST, lot alerts, drafts and recent documents", async () => {
    const { user, shop, product } = await stocked();
    const supplier = await createParty(user, shop, "suppliers");
    await createAndPost(user, shop, "purchase-bills", {
      supplierId: supplier.id,
      docDate: DAY,
      lines: [{ productId: product.id, unitId: shop.piece, qty: 10, rate: 100 }],
    });
    const sale = await createAndPost(user, shop, "sale-invoices", cashSale(shop, product.id));
    expectStatus(await user.post(`${shop.path}/sale-invoices`, { customerId: shop.cashCustomerId, docDate: DAY }), 201);

    const board = expectStatus(await user.get(`${shop.path}/dashboard?asOfDate=${DAY}`), 200);
    assert.equal(board.period, "today");
    assert.equal(board.fromDate, DAY);
    assert.deepEqual(board.kpis, {
      salesPostedTotal: 224,
      salesRetailTotal: 224,
      salesWholesaleTotal: 0,
      salesInvoiceCount: 1,
      receiptsTotal: 224,
      purchasesPostedTotal: 1120,
      purchaseBillCount: 1,
      customerReceivablesTotal: 0,
      customersWithDueCount: 0,
      unappliedCustomerCreditTotal: 0,
      supplierPayablesTotal: 1120,
      openPurchaseBillsCount: 1,
      netGstPayable: -96,
    });
    assert.deepEqual(board.gstSummary, {
      outputCgst: 12,
      outputSgst: 12,
      outputIgst: 0,
      outputTaxTotal: 24,
      inputCgst: 60,
      inputSgst: 60,
      inputIgst: 0,
      inputTaxTotal: 120,
      netLiability: -96,
    });
    assert.equal(board.series.length, 14);
    assert.deepEqual(board.series.at(-1), { date: DAY, salesTotal: 224, retailTotal: 224, wholesaleTotal: 0, receiptsTotal: 224 });
    assert.equal(board.series[0].date, "2026-11-17");
    assert.equal(board.lotAlerts.expiredCount, 1);
    assert.equal(board.lotAlerts.expiringSoonCount, 1);
    assert.deepEqual(board.lotAlerts.items.map((item: any) => [item.expiryDate, item.status, item.qtyOnHand]), [
      ["2026-11-25", "expired", 3],
      ["2026-12-10", "expiring_soon", 3],
    ]);
    assert.equal(board.draftCounts.saleInvoices, 1);
    assert.equal(board.draftCounts.purchaseBills, 0);
    assert.deepEqual(board.recentDocuments.slice(0, 2).map((doc: any) => doc.docType).sort(), ["receipt", "sale_invoice"]);
    assert.equal(board.recentDocuments.find((doc: any) => doc.docType === "sale_invoice").docNo, sale.docNo);

    const month = expectStatus(await user.get(`${shop.path}/dashboard?asOfDate=2026-12-05&period=month&chartDays=7`), 200);
    assert.equal(month.fromDate, "2026-12-01");
    assert.equal(month.kpis.salesPostedTotal, 0);
    assert.equal(month.series.length, 7);
    const week = expectStatus(await user.get(`${shop.path}/dashboard?asOfDate=2026-12-05&period=7d`), 200);
    assert.equal(week.fromDate, "2026-11-29");
    assert.equal(week.kpis.salesPostedTotal, 224);
    expectError(await user.get(`${shop.path}/dashboard?period=year`), 400, /period/);
    expectError(await user.get(`${shop.path}/dashboard?chartDays=31`), 400, /chartDays/);
    expectError(await newUser().get(`${shop.path}/dashboard`), 404);
  });
});
