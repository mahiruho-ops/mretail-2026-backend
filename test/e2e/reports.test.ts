import assert from "node:assert/strict";
import { describe, test } from "node:test";
import ExcelJS from "exceljs";
import {
  ACCESS_COOKIE,
  API_URL,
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

const NOVEMBER = "fromDate=2026-11-01&toDate=2026-11-30";
const AS_OF = "2026-12-15";

const ids = (body: any) => body.items.map((item: any) => item.lotId ?? item.id ?? item.productId);
const money = (value: number) => Math.round(value * 100) / 100;

async function download(user: Client, path: string, headers: Record<string, string> = {}) {
  const response = await fetch(`${API_URL}${path}`, { headers: { cookie: `${ACCESS_COOKIE}=t-${user.userId}`, ...headers } });
  return { status: response.status, headers: response.headers, body: Buffer.from(await response.arrayBuffer()) };
}

async function expectXlsx(user: Client, path: string, sheetName: string, dataRows: number): Promise<ExcelJS.Worksheet> {
  const file = await download(user, path);
  assert.equal(file.status, 200, file.body.toString());
  assert.match(file.headers.get("content-type") ?? "", /spreadsheetml\.sheet/);
  assert.match(file.headers.get("content-disposition") ?? "", /^attachment; filename=".+\.xlsx"$/);
  assert.deepEqual([...file.body.subarray(0, 4)], [0x50, 0x4b, 0x03, 0x04]);
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(file.body as any);
  const sheet = workbook.worksheets[0];
  assert.equal(sheet.name, sheetName);
  const paymentSection = sheetName === "Sales Report" ? 9 : 0;
  assert.equal(sheet.rowCount, 5 + dataRows + 1 + paymentSection);
  return sheet;
}

async function expectPdf(user: Client, path: string): Promise<void> {
  const file = await download(user, path);
  assert.equal(file.status, 200, file.body.toString());
  assert.equal(file.headers.get("content-type"), "application/pdf");
  assert.match(file.headers.get("content-disposition") ?? "", /^attachment; filename=".+\.pdf"$/);
  assert.equal(file.body.subarray(0, 5).toString(), "%PDF-");
  assert.ok(file.body.length > 1000);
}

async function salesShop() {
  const user = newUser();
  const shop = await createShop(user);
  const local = await createParty(user, shop, "customers", { name: "Anil Local" });
  const outside = await createParty(user, shop, "customers", { name: "Bharat Outside", stateCode: "29", stateName: "Karnataka" });
  const staff = expectStatus(await user.post(`${shop.path}/staff`, { name: "Asha Patil" }), 201);
  const service = await createProduct(user, shop, { type: "service", hsn: "999721", gstPercent: 18 });
  const line = (rate: number) => [{ productId: service.id, unitId: shop.piece, qty: 1, rate }];
  const s1 = await createAndPost(user, shop, "sale-invoices", {
    customerId: local.id,
    staffId: staff.id,
    docDate: "2026-11-10",
    discountAmount: 118,
    lines: line(1180),
    receipts: [{ mode: "cash", amount: 500 }],
  });
  const s2 = await createAndPost(user, shop, "sale-invoices", {
    customerId: outside.id,
    docDate: "2026-11-12",
    saleType: "wholesale",
    lines: line(1000),
    receipts: [{ mode: "upi", amount: 1180 }],
  });
  const note = await createAndPost(user, shop, "credit-notes", { saleInvoiceId: s2.id, docDate: "2026-11-13", lines: [{ saleLineId: s2.lines[0].id, qty: 0, amount: 100 }] });
  const s3 = await createAndPost(user, shop, "sale-invoices", { customerId: local.id, docDate: "2026-11-20", lines: line(590) });
  const s5 = await createAndPost(user, shop, "sale-invoices", {
    customerId: outside.id,
    docDate: "2026-11-25",
    saleType: "wholesale",
    creditToApply: note.grandTotal,
    lines: line(500),
  });
  expectStatus(await user.post(`${shop.path}/sale-invoices`, { customerId: local.id, docDate: "2026-11-26", lines: line(100) }), 201);
  await createAndPost(user, shop, "sale-invoices", { customerId: local.id, docDate: "2026-12-02", lines: line(100) });
  return { user, shop, local, outside, staff, note, s1, s2, s3, s5 };
}

async function stockShop() {
  const user = newUser();
  const shop = await createShop(user);
  const box = expectStatus(await user.post(`${shop.path}/units`, { name: "box of 12", code: "BOX12", baseUnitId: shop.piece, factor: 12 }), 201);
  const x = await createProduct(user, shop, { name: "Alpha Syrup", trackBatch: true, trackExpiry: true });
  const y = await createProduct(user, shop, { name: "Bravo Rice", gstPercent: 5, hsn: "1006" });
  const z = await createProduct(user, shop, { name: "Charlie Soap", hsn: "3401" });
  const w = await createProduct(user, shop, { name: "Delta Old Stock" });
  await createProduct(user, shop, { type: "service", name: "Aardvark Service", hsn: "999721", gstPercent: 18 });
  await postedOpeningStock(user, shop, [
    { productId: x.id, unitId: shop.piece, qty: 10, unitCost: 5, mrp: 10, batchNo: "X-OLD", expiryDate: "2026-12-01" },
    { productId: x.id, unitId: box.id, qty: 2, unitCost: 72, mrp: 100, batchNo: "X-NEW", expiryDate: "2027-06-30" },
    { productId: y.id, unitId: shop.piece, qty: 5, unitCost: 10 },
    { productId: w.id, unitId: shop.piece, qty: 1, unitCost: 1 },
  ]);
  expectStatus(await user.patch(`${shop.path}/products/${w.id}`, { isActive: false }), 200);
  return { user, shop, x, y, z, w };
}

async function expiryShop() {
  const user = newUser();
  const shop = await createShop(user);
  const customer = await createParty(user, shop, "customers");
  const product = await createProduct(user, shop, { name: "Expiring Drops", trackBatch: true, trackExpiry: true });
  const loose = await createProduct(user, shop, { name: "Loose Item" });
  const lot = (batchNo: string, expiryDate: string, qty: number, unitCost: number, mrp: number | null = null) => ({
    productId: product.id,
    unitId: shop.piece,
    qty,
    unitCost,
    mrp,
    batchNo,
    expiryDate,
  });
  const opening = await postedOpeningStock(user, shop, [
    lot("E1", "2026-12-10", 4, 10, 20),
    lot("E2", "2026-12-15", 2, 5),
    lot("E3", "2027-01-10", 3, 2),
    lot("E4", "2027-03-01", 1, 1),
    lot("E5", "2026-12-20", 1, 1),
    { productId: loose.id, unitId: shop.piece, qty: 9, unitCost: 1 },
  ]);
  const byBatch = Object.fromEntries(opening.lots.filter((item: any) => item.batchNo).map((item: any) => [item.batchNo, item]));
  await createAndPost(user, shop, "sale-invoices", {
    customerId: customer.id,
    docDate: DAY,
    lines: [{ productId: product.id, unitId: shop.piece, qty: 1, rate: 5, lotId: byBatch.E5.id }],
  });
  return { user, shop, opening, byBatch };
}

describe("reports", () => {
  test("sales report: posted invoices in the period, settlement per invoice, filters, and totals over every page", async () => {
    const { user, shop, local, outside, staff, note, s1, s2, s3, s5 } = await salesShop();
    const path = `${shop.path}/reports/sales`;

    const all = expectStatus(await user.get(`${path}?${NOVEMBER}`), 200);
    assert.equal(all.meta.report, "sales");
    assert.equal(all.meta.company.gstin.length, 15);
    assert.deepEqual(all.meta.filters, {
      fromDate: "2026-11-01",
      toDate: "2026-11-30",
      saleType: null,
      supplyType: null,
      customerId: null,
      customerName: null,
      staffId: null,
      staffName: null,
      paymentStatus: "all",
    });
    assert.deepEqual(ids(all), [s1.id, s2.id, s3.id, s5.id]);
    assert.equal(all.total, 4);

    const [r1, r2, r3, r5] = all.items;
    assert.equal(r1.docNo, s1.docNo);
    assert.equal(r1.customerName, "Anil Local");
    assert.equal(r1.staffName, "Asha Patil");
    assert.equal(r1.saleType, "retail");
    assert.equal(r1.supplyType, "intra");
    assert.equal(r1.discountAmount, 118);
    assert.equal(r1.discountAmount, s1.discountAmount);
    assert.equal(r1.taxableTotal, s1.taxableTotal);
    assert.equal(r1.totalTax, money(s1.cgstTotal + s1.sgstTotal));
    assert.equal(r1.grandTotal, s1.grandTotal);
    assert.equal(r1.paidAmount, 500);
    assert.equal(r1.dueAmount, money(s1.grandTotal - 500));

    assert.equal(r2.supplyType, "inter");
    assert.equal(r2.saleType, "wholesale");
    assert.equal(r2.igstTotal, s2.igstTotal);
    assert.equal(r2.totalTax, s2.igstTotal);
    assert.equal(r2.paidAmount, 1180);
    assert.equal(r2.creditNoteAmount, note.grandTotal);
    assert.equal(r2.dueAmount, 0);
    assert.equal(r3.paidAmount, 0);
    assert.equal(r3.dueAmount, s3.grandTotal);
    assert.equal(r5.paidAmount, note.grandTotal);
    assert.equal(r5.dueAmount, money(s5.grandTotal - note.grandTotal));

    const grand = money(s1.grandTotal + s2.grandTotal + s3.grandTotal + s5.grandTotal);
    const expectedSummary = {
      invoiceCount: 4,
      retailCount: 2,
      wholesaleCount: 2,
      grandTotal: grand,
      paidTotal: money(500 + 1180 + note.grandTotal),
      creditNoteTotal: note.grandTotal,
      dueTotal: money(r1.dueAmount + r3.dueAmount + r5.dueAmount),
      discountTotal: 118,
    };
    for (const [key, value] of Object.entries(expectedSummary)) assert.equal(all.summary[key], value, key);
    assert.equal(all.summary.totalTax, money(all.items.reduce((sum: number, item: any) => sum + item.totalTax, 0)));

    const page = expectStatus(await user.get(`${path}?${NOVEMBER}&limit=1&offset=1`), 200);
    assert.deepEqual(ids(page), [s2.id]);
    assert.equal(page.total, 4);
    assert.deepEqual(page.summary, all.summary);

    const filtered = async (query: string) => ids(expectStatus(await user.get(`${path}?${NOVEMBER}&${query}`), 200));
    assert.deepEqual(await filtered("saleType=wholesale"), [s2.id, s5.id]);
    assert.deepEqual(await filtered("supplyType=inter"), [s2.id, s5.id]);
    assert.deepEqual(await filtered(`customerId=${local.id}`), [s1.id, s3.id]);
    assert.deepEqual(await filtered(`customerId=${outside.id}&paymentStatus=due`), [s5.id]);
    assert.deepEqual(await filtered(`staffId=${staff.id}`), [s1.id]);
    assert.deepEqual(await filtered("paymentStatus=paid"), [s2.id]);
    assert.deepEqual(await filtered("paymentStatus=due"), [s1.id, s3.id, s5.id]);
    const named = expectStatus(await user.get(`${path}?${NOVEMBER}&staffId=${staff.id}`), 200);
    assert.equal(named.meta.filters.staffName, "Asha Patil");
    assert.equal(named.summary.invoiceCount, 1);
    assert.equal(all.summary.unappliedCreditTotal, null);
    assert.equal(expectStatus(await user.get(`${path}?${NOVEMBER}&customerId=${outside.id}`), 200).summary.unappliedCreditTotal, 0);

    expectError(await user.get(`${path}?fromDate=2026-11-30&toDate=2026-11-01`), 400, /fromDate cannot be after toDate/);
    expectError(await user.get(`${path}?saleType=bulk`), 400, /saleType must be retail or wholesale/);
    expectError(await user.get(`${path}?paymentStatus=late`), 400, /paymentStatus must be all, paid, or due/);
    expectError(await user.get(`${path}?limit=101`), 400, /limit must be an integer from 1 to 100/);
    const other = await createShop(user);
    expectError(await user.get(`${path}?customerId=${other.cashCustomerId}`), 400, /customerId is not a customer of this shop/);
    const defaults = expectStatus(await user.get(path), 200);
    assert.equal(defaults.meta.filters.fromDate, `${defaults.meta.filters.toDate.slice(0, 8)}01`);
  });

  test("purchase report: posted bills, payments plus applied credit, debit notes, and filters", async () => {
    const user = newUser();
    const shop = await createShop(user);
    const local = await createParty(user, shop, "suppliers", { name: "Pune Pharma" });
    const outside = await createParty(user, shop, "suppliers", { name: "Karnataka Distributors", stateCode: "29", stateName: "Karnataka" });
    const product = await createProduct(user, shop);
    const bill = (supplierId: string, docDate: string, qty: number, extra: Record<string, unknown> = {}) => ({
      supplierId,
      docDate,
      taxMode: "exclusive",
      lines: [{ productId: product.id, unitId: shop.piece, qty, rate: 100 }],
      ...extra,
    });
    const b1 = await createAndPost(user, shop, "purchase-bills", bill(local.id, "2026-11-05", 10, { payments: [{ mode: "bank", amount: 500 }] }));
    const b2 = await createAndPost(user, shop, "purchase-bills", bill(outside.id, "2026-11-15", 5, { payments: [{ mode: "upi", amount: 560 }] }));
    const debit = await createAndPost(user, shop, "debit-notes", { purchaseBillId: b2.id, docDate: "2026-11-16", lines: [{ purchaseLineId: b2.lines[0].id, qty: 1 }] });
    const b3 = await createAndPost(user, shop, "purchase-bills", bill(outside.id, "2026-11-20", 2, { creditToApply: debit.grandTotal }));
    expectStatus(await user.post(`${shop.path}/purchase-bills`, bill(local.id, "2026-11-21", 1)), 201);
    const path = `${shop.path}/reports/purchases`;

    const all = expectStatus(await user.get(`${path}?${NOVEMBER}`), 200);
    assert.equal(all.meta.report, "purchases");
    assert.deepEqual(ids(all), [b1.id, b2.id, b3.id]);
    const [r1, r2, r3] = all.items;
    assert.equal(r1.supplierName, "Pune Pharma");
    assert.equal(r1.supplyType, "intra");
    assert.equal(r1.grandTotal, 1120);
    assert.equal(r1.paidAmount, 500);
    assert.equal(r1.dueAmount, 620);
    assert.equal(r2.supplyType, "inter");
    assert.equal(r2.igstTotal, b2.igstTotal);
    assert.equal(r2.paidAmount, 560);
    assert.equal(r2.debitNoteAmount, debit.grandTotal);
    assert.equal(r2.dueAmount, 0);
    assert.equal(r3.paidAmount, debit.grandTotal);
    assert.equal(r3.dueAmount, money(b3.grandTotal - debit.grandTotal));
    assert.equal(all.summary.billCount, 3);
    assert.equal(all.summary.grandTotal, money(b1.grandTotal + b2.grandTotal + b3.grandTotal));
    assert.equal(all.summary.debitNoteTotal, debit.grandTotal);
    assert.equal(all.summary.dueTotal, money(620 + r3.dueAmount));
    assert.equal(all.summary.paidTotal, money(500 + 560 + debit.grandTotal));

    const filtered = async (query: string) => ids(expectStatus(await user.get(`${path}?${NOVEMBER}&${query}`), 200));
    assert.deepEqual(await filtered(`supplierId=${outside.id}`), [b2.id, b3.id]);
    assert.deepEqual(await filtered("supplyType=intra"), [b1.id]);
    assert.deepEqual(await filtered("paymentStatus=paid"), [b2.id]);
    assert.deepEqual(await filtered("paymentStatus=due"), [b1.id, b3.id]);
    assert.deepEqual(await filtered("limit=1"), [b1.id]);
    assert.deepEqual(ids(expectStatus(await user.get(`${path}?fromDate=2026-11-10&toDate=2026-11-30`), 200)), [b2.id, b3.id]);
    expectError(await user.get(`${path}?supplierId=not-an-id`), 400, /supplierId must be an id/);

    assert.equal(all.summary.unappliedCreditTotal, null);
    assert.equal(expectStatus(await user.get(`${path}?${NOVEMBER}&supplierId=${outside.id}`), 200).summary.unappliedCreditTotal, 0);
    const excess = await createAndPost(user, shop, "debit-notes", { purchaseBillId: b2.id, docDate: "2026-11-17", lines: [{ purchaseLineId: b2.lines[0].id, qty: 1 }] });
    const owed = expectStatus(await user.get(`${path}?${NOVEMBER}&supplierId=${outside.id}`), 200);
    assert.equal(owed.summary.unappliedCreditTotal, excess.grandTotal);
    assert.equal(owed.summary.dueTotal, r3.dueAmount);
    const balance = expectStatus(await user.get(`${shop.path}/supplier-balances/${outside.id}`), 200);
    assert.equal(balance.unappliedCredit, excess.grandTotal);
    assert.equal(balance.balance, money(owed.summary.dueTotal - owed.summary.unappliedCreditTotal));
    const sheet = await expectXlsx(user, `${path}/export?format=xlsx&${NOVEMBER}&supplierId=${outside.id}`, "Purchase Report", 2);
    assert.match(String(sheet.getRow(3).getCell(1).value), new RegExp(`Unapplied credit \\(all dates\\): ₹ ${excess.grandTotal}\\.00`));
  });

  test("stock valuation: physical products, sellable and expired split, value at cost, and filters", async () => {
    const { user, shop, x, y, z, w } = await stockShop();
    const path = `${shop.path}/reports/stock?asOfDate=${AS_OF}`;

    const report = expectStatus(await user.get(path), 200);
    assert.equal(report.meta.filters.stockStatus, "in_stock");
    assert.equal(report.meta.filters.isActive, "true");
    assert.deepEqual(ids(report), [x.id, y.id]);
    assert.deepEqual(report.items[0], {
      productId: x.id,
      sku: x.sku,
      productName: "Alpha Syrup",
      hsn: "3004",
      gstPercent: 12,
      unitCode: report.items[0].unitCode,
      unitName: "piece",
      isActive: true,
      activeLotCount: 2,
      qtyOnHand: 34,
      sellableQty: 24,
      expiredQty: 10,
      stockValueAtCost: 194,
      sellableValueAtCost: 144,
      expiredValueAtCost: 50,
      nextLotMrp: 8.3333,
      avgUnitCost: 5.71,
    });
    assert.equal(report.items[1].nextLotMrp, null);
    assert.equal(report.items[1].stockValueAtCost, 50);
    assert.deepEqual(report.summary, {
      productCount: 2,
      inStockProductCount: 2,
      zeroStockProductCount: 0,
      totalQtyOnHand: 39,
      totalSellableQty: 29,
      totalExpiredQty: 10,
      totalStockValueAtCost: 244,
      totalSellableValueAtCost: 194,
      totalExpiredValueAtCost: 50,
    });

    const filtered = async (query: string) => ids(expectStatus(await user.get(`${path}&${query}`), 200));
    assert.deepEqual(await filtered("stockStatus=zero_stock"), [z.id]);
    assert.deepEqual(await filtered("stockStatus=all"), [x.id, y.id, z.id]);
    assert.deepEqual(await filtered("isActive=false"), [w.id]);
    assert.deepEqual(await filtered("isActive=all"), [x.id, y.id, w.id]);
    assert.deepEqual(await filtered("isActive=all&stockStatus=all&limit=100"), [x.id, y.id, z.id, w.id]);
    assert.deepEqual(await filtered(`search=${x.sku}`), [x.id]);
    assert.deepEqual(await filtered("search=1006"), [y.id]);
    assert.deepEqual(await filtered("gstPercent=5"), [y.id]);
    const all = expectStatus(await user.get(`${path}&stockStatus=all`), 200);
    assert.equal(all.summary.zeroStockProductCount, 1);
    expectError(await user.get(`${path}&gstPercent=7`), 400, /gstPercent must be 0, 5, 12, 18, or 28/);
    expectError(await user.get(`${path}&stockStatus=low`), 400, /stockStatus must be in_stock, zero_stock, or all/);

    const today = expectStatus(await user.get(`${shop.path}/reports/stock?asOfDate=2026-11-30`), 200);
    assert.equal(today.items[0].expiredQty, 0);
    assert.equal(today.items[0].nextLotMrp, 10);
  });

  test("expiry report: in-stock lots with expiry, at risk by default, days to expiry, and status filters", async () => {
    const { user, shop, byBatch } = await expiryShop();
    const path = `${shop.path}/reports/expiry?asOfDate=${AS_OF}`;

    const report = expectStatus(await user.get(path), 200);
    assert.deepEqual(report.meta.filters, { asOfDate: AS_OF, withinDays: 30, status: "at_risk", search: null });
    assert.deepEqual(ids(report), [byBatch.E1.id, byBatch.E2.id, byBatch.E3.id]);
    assert.deepEqual(
      report.items.map((item: any) => [item.batchNo, item.daysToExpiry, item.expiryStatus, item.valueAtCost]),
      [
        ["E1", -5, "expired", 40],
        ["E2", 0, "expiring_soon", 10],
        ["E3", 26, "expiring_soon", 6],
      ],
    );
    const first = report.items[0];
    assert.equal(first.mrp, 20);
    assert.equal(first.unitCost, 10);
    assert.equal(first.qtyOnHand, 4);
    assert.equal(first.sourceType, "opening_stock");
    assert.match(first.sourceDocNo, /\//);
    assert.equal(report.items[1].mrp, null);
    assert.deepEqual(report.summary, {
      lotCount: 3,
      expiredLotCount: 1,
      expiringSoonLotCount: 2,
      validLotCount: 0,
      totalQty: 9,
      expiredQty: 4,
      expiringSoonQty: 5,
      totalValueAtCost: 56,
      expiredValueAtCost: 40,
      expiringSoonValueAtCost: 16,
    });

    const filtered = async (query: string) => ids(expectStatus(await user.get(`${path}&${query}`), 200));
    assert.deepEqual(await filtered("status=expired"), [byBatch.E1.id]);
    assert.deepEqual(await filtered("status=expiring_soon"), [byBatch.E2.id, byBatch.E3.id]);
    assert.deepEqual(await filtered("status=valid"), [byBatch.E4.id]);
    assert.deepEqual(await filtered("status=all"), [byBatch.E1.id, byBatch.E2.id, byBatch.E3.id, byBatch.E4.id]);
    assert.deepEqual(await filtered("withinDays=10"), [byBatch.E1.id, byBatch.E2.id]);
    assert.deepEqual(await filtered("status=all&search=E3"), [byBatch.E3.id]);
    const all = expectStatus(await user.get(`${path}&status=all`), 200);
    assert.equal(all.summary.validLotCount, 1);
    expectError(await user.get(`${path}&withinDays=0`), 400, /withinDays must be an integer from 1 to 365/);
    expectError(await user.get(`${path}&status=soon`), 400, /status must be expired, expiring_soon, at_risk, valid, or all/);
  });

  test("every report downloads as Excel and PDF with the totals row, even when empty", async () => {
    const sales = await salesShop();
    const salesSheet = await expectXlsx(sales.user, `${sales.shop.path}/reports/sales/export?format=xlsx&${NOVEMBER}`, "Sales Report", 4);
    const header = salesSheet.getRow(5).values as unknown[];
    assert.equal(header[1], "Date");
    assert.equal(salesSheet.getRow(6).getCell(2).value, sales.s1.docNo);
    const grandColumn = header.indexOf("Grand Total");
    const totals = salesSheet.getRow(10);
    assert.equal(totals.getCell(1).value, "Total (4 invoices)");
    const summary = expectStatus(await sales.user.get(`${sales.shop.path}/reports/sales?${NOVEMBER}`), 200).summary;
    assert.equal(totals.getCell(grandColumn).value, summary.grandTotal);
    assert.equal(salesSheet.getRow(6).getCell(grandColumn).numFmt, "#,##0.00");
    const named = await download(sales.user, `${sales.shop.path}/reports/sales/export?format=pdf&${NOVEMBER}`);
    assert.equal(named.headers.get("content-disposition"), 'attachment; filename="sales-2026-11-01-to-2026-11-30.pdf"');
    await expectPdf(sales.user, `${sales.shop.path}/reports/sales/export?format=pdf&${NOVEMBER}`);

    await expectXlsx(sales.user, `${sales.shop.path}/reports/sales/export?format=xlsx&fromDate=2020-01-01&toDate=2020-01-31`, "Sales Report", 0);
    await expectPdf(sales.user, `${sales.shop.path}/reports/sales/export?format=pdf&fromDate=2020-01-01&toDate=2020-01-31`);
    await expectXlsx(sales.user, `${sales.shop.path}/reports/purchases/export?format=xlsx`, "Purchase Report", 0);
    await expectPdf(sales.user, `${sales.shop.path}/reports/purchases/export?format=pdf`);

    const stock = await stockShop();
    const stockSheet = await expectXlsx(stock.user, `${stock.shop.path}/reports/stock/export?format=xlsx&asOfDate=${AS_OF}`, "Stock Valuation", 2);
    const stockHeader = stockSheet.getRow(5).values as unknown[];
    assert.equal(stockSheet.getRow(6).getCell(stockHeader.indexOf("Next Lot MRP")).value, 8.3333);
    assert.equal(stockSheet.getRow(8).getCell(stockHeader.indexOf("Stock Value")).value, 244);
    await expectPdf(stock.user, `${stock.shop.path}/reports/stock/export?format=pdf&asOfDate=${AS_OF}`);
    const stockFile = await download(stock.user, `${stock.shop.path}/reports/stock/export?format=xlsx&asOfDate=${AS_OF}`);
    assert.equal(stockFile.headers.get("content-disposition"), `attachment; filename="stock-${AS_OF}.xlsx"`);

    const expiry = await expiryShop();
    const expirySheet = await expectXlsx(expiry.user, `${expiry.shop.path}/reports/expiry/export?format=xlsx&asOfDate=${AS_OF}&status=all`, "Expiry Report", 4);
    assert.equal(expirySheet.getRow(7).getCell(6).value, "expiring soon");
    await expectPdf(expiry.user, `${expiry.shop.path}/reports/expiry/export?format=pdf&asOfDate=${AS_OF}`);

    const hindi = await createParty(sales.user, sales.shop, "customers", { name: "श्री गणेश मेडिकल" });
    const service = await createProduct(sales.user, sales.shop, { type: "service", hsn: "999721", gstPercent: 18 });
    await createAndPost(sales.user, sales.shop, "sale-invoices", { customerId: hindi.id, docDate: "2026-11-28", lines: [{ productId: service.id, unitId: sales.shop.piece, qty: 1, rate: 100 }] });
    const pdf = await download(sales.user, `${sales.shop.path}/reports/sales/export?format=pdf&${NOVEMBER}&customerId=${hindi.id}`);
    assert.equal(pdf.status, 200);
    assert.match(pdf.body.toString("latin1"), /\/BaseFont \/[A-Z]{6}\+NotoSansDevanagari-(Regular|Bold)/);
  });

  test("exports refuse a bad format, expose the filename to the client, and stay inside the shop", async () => {
    const user = newUser();
    const shop = await createShop(user);
    for (const report of ["sales", "purchases", "stock", "expiry"]) {
      expectError(await user.get(`${shop.path}/reports/${report}/export?format=csv`), 400, /format must be xlsx or pdf/);
      expectError(await user.get(`${shop.path}/reports/${report}/export`), 400, /format must be xlsx or pdf/);
    }

    const origin = process.env.CLIENT_ORIGIN ?? "http://localhost:5173";
    const cors = await download(user, `${shop.path}/reports/stock/export?format=xlsx`, { origin });
    assert.equal(cors.status, 200);
    assert.equal(cors.headers.get("access-control-allow-origin"), origin);
    assert.match(cors.headers.get("access-control-expose-headers") ?? "", /Content-Disposition/i);

    const stranger = newUser();
    expectError(await stranger.get(`${shop.path}/reports/sales`), 404, /Company not found/);
    assert.equal((await download(stranger, `${shop.path}/reports/expiry/export?format=pdf`)).status, 404);
  });
});
