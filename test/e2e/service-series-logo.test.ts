import assert from "node:assert/strict";
import { describe, test } from "node:test";
import ExcelJS from "exceljs";
import {
  ACCESS_COOKIE,
  API_URL,
  type Client,
  type Shop,
  createAndPost,
  createParty,
  createProduct,
  createShop,
  expectError,
  expectStatus,
  gstin,
  newUser,
  postedOpeningStock,
} from "./helpers.ts";

const FY = "2026-27";
const NOVEMBER = "fromDate=2026-11-01&toDate=2026-11-30";
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");

function pngHeader(width: number, height: number): Buffer {
  const header = Buffer.alloc(33);
  PNG.copy(header, 0, 0, 16);
  header.writeUInt32BE(width, 16);
  header.writeUInt32BE(height, 20);
  return header;
}

function jpeg(width: number, height: number): Buffer {
  const frame = Buffer.from([0xff, 0xc0, 0x00, 0x11, 0x08, 0, 0, 0, 0, 0x03, 0x01, 0x22, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01]);
  frame.writeUInt16BE(height, 5);
  frame.writeUInt16BE(width, 7);
  const app0 = Buffer.from([0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00]);
  return Buffer.concat([Buffer.from([0xff, 0xd8]), app0, frame, Buffer.from([0xff, 0xd9])]);
}

async function raw(user: Client, method: string, path: string, body?: Buffer, headers: Record<string, string> = {}) {
  const response = await fetch(`${API_URL}${path}`, {
    method,
    headers: { cookie: `${ACCESS_COOKIE}=t-${user.userId}`, ...headers },
    body,
  });
  const bytes = Buffer.from(await response.arrayBuffer());
  let json: any = null;
  try {
    json = JSON.parse(bytes.toString());
  } catch {
    // binary
  }
  return { status: response.status, headers: response.headers, bytes, json };
}

const upload = (user: Client, shop: Shop, body: Buffer, type = "image/png") => raw(user, "PUT", `${shop.path}/logo`, body, { "content-type": type });

async function seriesShop() {
  const user = newUser();
  const shop = await createShop(user);
  const customer = await createParty(user, shop, "customers");
  const goods = await createProduct(user, shop, { name: "Shampoo" });
  const service = await createProduct(user, shop, { type: "service", name: "Haircut", hsn: "999721", gstPercent: 18 });
  await postedOpeningStock(user, shop, [{ productId: goods.id, unitId: shop.piece, qty: 50, unitCost: 10 }]);
  const line = (productId: string, rate = 100) => ({ productId, unitId: shop.piece, qty: 1, rate });
  const sale = (...lines: Array<Record<string, unknown>>) => ({ customerId: customer.id, docDate: "2026-11-30", lines });
  return { user, shop, customer, goods, service, line, sale };
}

describe("separate service series", () => {
  test("off by default: goods, services and mixed sales share the INV series", async () => {
    const { user, shop, goods, service, line, sale } = await seriesShop();
    const company = expectStatus(await user.get(shop.path), 200);
    assert.equal(company.separateServiceSeries, false);
    const series = expectStatus(await user.get(`${shop.path}/document-series?fy=${FY}`), 200);
    assert.deepEqual(
      series.items.find((item: any) => item.docType === "service_sale_invoice"),
      { docType: "service_sale_invoice", fy: FY, prefix: "SRV", nextNumber: 1, nextDocNo: `SRV/${FY}/0001`, editable: true },
    );
    const docNos = [];
    for (const body of [sale(line(goods.id)), sale(line(service.id)), sale(line(goods.id), line(service.id))]) {
      docNos.push((await createAndPost(user, shop, "sale-invoices", body)).docNo);
    }
    assert.deepEqual(docNos, [`INV/${FY}/0001`, `INV/${FY}/0002`, `INV/${FY}/0003`]);
  });

  test("on: services get their own series, mixed sales are refused, and turning it off goes back to INV", async () => {
    const { user, shop, goods, service, line, sale } = await seriesShop();
    const mixedEarlier = expectStatus(await user.post(`${shop.path}/sale-invoices`, sale(line(goods.id), line(service.id))), 201);
    expectError(await user.patch(shop.path, { separateServiceSeries: "yes" }), 400, /separateServiceSeries must be a boolean/);
    const on = expectStatus(await user.patch(shop.path, { separateServiceSeries: true }), 200);
    assert.equal(on.separateServiceSeries, true);

    const mixedMessage = /separate service series is on; put physical products and services on separate invoices/;
    expectError(await user.post(`${shop.path}/sale-invoices`, sale(line(goods.id), line(service.id))), 400, mixedMessage);
    const goodsDraft = expectStatus(await user.post(`${shop.path}/sale-invoices`, sale(line(goods.id))), 201);
    expectError(await user.patch(`${shop.path}/sale-invoices/${goodsDraft.id}`, { lines: [line(goods.id), line(service.id)] }), 400, mixedMessage);
    expectError(await user.post(`${shop.path}/sale-invoices/${mixedEarlier.id}/post`), 400, mixedMessage);

    expectStatus(await user.patch(`${shop.path}/document-series/service_sale_invoice`, { prefix: "svc", fy: FY }), 200);
    const first = await createAndPost(user, shop, "sale-invoices", sale(line(service.id, 590)));
    assert.equal(first.docNo, `SVC/${FY}/0001`);
    const goodsPosted = expectStatus(await user.post(`${shop.path}/sale-invoices/${goodsDraft.id}/post`), 200);
    assert.equal(goodsPosted.docNo, `INV/${FY}/0001`);
    assert.equal((await createAndPost(user, shop, "sale-invoices", sale(line(service.id)))).docNo, `SVC/${FY}/0002`);
    expectError(await user.patch(`${shop.path}/document-series/service_sale_invoice`, { prefix: "SRV", fy: FY }), 400, /already posted/);

    const note = await createAndPost(user, shop, "credit-notes", { saleInvoiceId: first.id, docDate: "2026-11-30", lines: [{ saleLineId: first.lines[0].id, qty: 0, amount: 100 }] });
    const notePrint = expectStatus(await user.get(`${shop.path}/credit-notes/${note.id}/print`), 200);
    assert.equal(notePrint.sourceDocNo, `SVC/${FY}/0001`);

    expectStatus(await user.patch(shop.path, { separateServiceSeries: false }), 200);
    expectStatus(await user.post(`${shop.path}/sale-invoices/${mixedEarlier.id}/post`), 200);
    assert.equal((await createAndPost(user, shop, "sale-invoices", sale(line(service.id)))).docNo, `INV/${FY}/0003`);
    const old = expectStatus(await user.get(`${shop.path}/sale-invoices/${first.id}`), 200);
    assert.equal(old.docNo, `SVC/${FY}/0001`);
  });

  test("turning it on is refused while another document type uses the service prefix", async () => {
    const { user, shop } = await seriesShop();
    expectStatus(await user.patch(`${shop.path}/document-series/sale_invoice`, { prefix: "SRV", fy: FY }), 200);
    expectError(
      await user.patch(shop.path, { separateServiceSeries: true }),
      409,
      new RegExp(`prefix SRV is already used by sale_invoice in ${FY}; change the service_sale_invoice prefix`),
    );
    assert.equal(expectStatus(await user.get(shop.path), 200).separateServiceSeries, false);
    expectStatus(await user.patch(`${shop.path}/document-series/service_sale_invoice`, { prefix: "SV", fy: FY }), 200);
    assert.equal(expectStatus(await user.patch(shop.path, { separateServiceSeries: true }), 200).separateServiceSeries, true);
    const created = expectStatus(await newUser().post("/companies", { legalName: "Series On Shop", stateCode: "27", stateName: "Maharashtra", gstin: gstin(), separateServiceSeries: true }), 201);
    assert.equal(created.separateServiceSeries, true);
  });
});

describe("company logo", () => {
  test("the owner uploads, replaces and deletes a logo; members read it with an ETag", async () => {
    const { user, shop, goods, customer, line } = await seriesShop();
    const fresh = expectStatus(await user.get(shop.path), 200);
    assert.equal(fresh.hasLogo, false);
    assert.equal(fresh.logoUpdatedAt, null);
    expectError(await user.get(`${shop.path}/logo`), 404, /Company has no logo/);

    const saved = await upload(user, shop, PNG);
    assert.equal(saved.status, 200, saved.bytes.toString());
    assert.equal(saved.json.hasLogo, true);
    assert.ok(saved.json.logoUpdatedAt);
    assert.equal(saved.json.separateServiceSeries, false);
    const listed = expectStatus(await user.get("/companies"), 200).find((item: any) => item.id === shop.id);
    assert.equal(listed.hasLogo, true);

    const logo = await raw(user, "GET", `${shop.path}/logo`);
    assert.equal(logo.status, 200);
    assert.equal(logo.headers.get("content-type"), "image/png");
    assert.equal(logo.headers.get("x-content-type-options"), "nosniff");
    assert.ok(logo.bytes.equals(PNG));
    const etag = logo.headers.get("etag")!;
    assert.match(etag, /^"\d+"$/);
    assert.equal((await raw(user, "GET", `${shop.path}/logo`, undefined, { "if-none-match": etag })).status, 304);

    const sale = await createAndPost(user, shop, "sale-invoices", { customerId: customer.id, docDate: "2026-11-30", lines: [line(goods.id)], receipts: [{ mode: "cash", amount: 50 }] });
    const print = expectStatus(await user.get(`${shop.path}/sale-invoices/${sale.id}/print`), 200);
    assert.equal(print.company.hasLogo, true);
    assert.equal(print.company.logoUpdatedAt, saved.json.logoUpdatedAt);
    const voucher = expectStatus(await user.get(`${shop.path}/receipts/${sale.receipts[0].id}/print`), 200);
    assert.equal(voucher.company.hasLogo, true);

    const withLogo = await raw(user, "GET", `${shop.path}/reports/sales/export?format=pdf&${NOVEMBER}`);
    assert.equal(withLogo.status, 200);
    assert.match(withLogo.bytes.toString("latin1"), /\/Subtype \/Image/);

    const replaced = await upload(user, shop, jpeg(300, 120), "image/jpeg");
    assert.equal(replaced.status, 200, replaced.bytes.toString());
    assert.notEqual(replaced.json.logoUpdatedAt, saved.json.logoUpdatedAt);
    const jpegLogo = await raw(user, "GET", `${shop.path}/logo`, undefined, { "if-none-match": etag });
    assert.equal(jpegLogo.status, 200);
    assert.equal(jpegLogo.headers.get("content-type"), "image/jpeg");

    const removed = expectStatus(await user.del(`${shop.path}/logo`), 200);
    assert.equal(removed.hasLogo, false);
    assert.equal(removed.logoUpdatedAt, null);
    expectError(await user.get(`${shop.path}/logo`), 404);
    assert.equal(expectStatus(await user.get(`${shop.path}/sale-invoices/${sale.id}/print`), 200).company.hasLogo, false);
    const withoutLogo = await raw(user, "GET", `${shop.path}/reports/sales/export?format=pdf&${NOVEMBER}`);
    assert.doesNotMatch(withoutLogo.bytes.toString("latin1"), /\/Subtype \/Image/);
  });

  test("uploads must be a real PNG or JPEG within the size and pixel limits, from the owner", async () => {
    const user = newUser();
    const shop = await createShop(user);
    const refused = async (body: Buffer, message: RegExp, type = "image/png") => {
      const response = await upload(user, shop, body, type);
      assert.equal(response.status, 400, response.bytes.toString());
      assert.match(response.json.message, message);
    };
    await refused(Buffer.alloc(0), /Logo image \(PNG or JPEG\) is required/);
    await refused(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>'), /Logo must be a valid PNG or JPEG image/);
    await refused(Buffer.from("GIF89a-not-allowed"), /Logo must be a valid PNG or JPEG image/, "image/gif");
    await refused(Buffer.concat([PNG, Buffer.alloc(600 * 1024)]), /Logo must be 512 KB or smaller/);
    await refused(pngHeader(5000, 100), /Logo must be at most 2048 by 2048 pixels/);
    await refused(jpeg(100, 4000), /Logo must be at most 2048 by 2048 pixels/, "image/jpeg");
    assert.equal(expectStatus(await user.get(shop.path), 200).hasLogo, false);

    const stranger = newUser();
    assert.equal((await upload(stranger, shop, PNG)).status, 404);
    assert.equal((await raw(stranger, "GET", `${shop.path}/logo`)).status, 404);
    expectError(await stranger.del(`${shop.path}/logo`), 404);
  });
});

describe("sales report payments by mode", () => {
  test("receipts on the report's invoices by mode, plus applied credit, add up to paidTotal", async () => {
    const user = newUser();
    const shop = await createShop(user);
    const customer = await createParty(user, shop, "customers", { name: "Meena" });
    const other = await createParty(user, shop, "customers", { name: "Other" });
    const service = await createProduct(user, shop, { type: "service", hsn: "999721", gstPercent: 18 });
    const line = (rate: number) => [{ productId: service.id, unitId: shop.piece, qty: 1, rate }];
    const paidUp = await createAndPost(user, shop, "sale-invoices", { customerId: customer.id, docDate: "2026-11-02", lines: line(590), receipts: [{ mode: "cash", amount: 590 }] });
    const note = await createAndPost(user, shop, "credit-notes", { saleInvoiceId: paidUp.id, docDate: "2026-11-03", lines: [{ saleLineId: paidUp.lines[0].id, qty: 0, amount: 100 }] });
    const split = await createAndPost(user, shop, "sale-invoices", {
      customerId: customer.id,
      docDate: "2026-11-10",
      lines: line(1000),
      receipts: [
        { mode: "cash", amount: 100 },
        { mode: "upi", amount: 200 },
        { mode: "card", amount: 300, cardLast4: "4242" },
        { mode: "bank", amount: 50 },
      ],
    });
    const later = await createAndPost(user, shop, "sale-invoices", { customerId: customer.id, docDate: "2026-11-20", lines: line(500), creditToApply: note.grandTotal });
    await createAndPost(user, shop, "receipts", { saleInvoiceId: later.id, docDate: "2026-12-05", mode: "upi", amount: 100 });
    expectStatus(await user.post(`${shop.path}/receipts`, { saleInvoiceId: later.id, docDate: "2026-12-06", mode: "cash", amount: 50 }), 201);
    await createAndPost(user, shop, "sale-invoices", { customerId: other.id, docDate: "2026-11-15", lines: line(200), receipts: [{ mode: "card", amount: 200 }] });
    await createAndPost(user, shop, "sale-invoices", { customerId: customer.id, docDate: "2026-12-01", lines: line(300), receipts: [{ mode: "cash", amount: 300 }] });
    const path = `${shop.path}/reports/sales`;

    const mine = expectStatus(await user.get(`${path}?${NOVEMBER}&customerId=${customer.id}&limit=1`), 200);
    assert.deepEqual(mine.paymentBreakdown, {
      byMode: [
        { mode: "cash", receiptCount: 2, amount: 690 },
        { mode: "upi", receiptCount: 2, amount: 300 },
        { mode: "card", receiptCount: 1, amount: 300 },
        { mode: "bank", receiptCount: 1, amount: 50 },
      ],
      receiptsTotal: 1340,
      creditAppliedCount: 1,
      creditAppliedAmount: note.grandTotal,
      totalSettled: 1340 + note.grandTotal,
    });
    assert.equal(mine.paymentBreakdown.totalSettled, mine.summary.paidTotal);
    assert.equal(mine.items.length, 1);

    const all = expectStatus(await user.get(`${path}?${NOVEMBER}`), 200);
    assert.equal(all.paymentBreakdown.byMode[2].amount, 500);
    assert.equal(all.paymentBreakdown.totalSettled, all.summary.paidTotal);
    const due = expectStatus(await user.get(`${path}?${NOVEMBER}&paymentStatus=due`), 200);
    assert.equal(due.paymentBreakdown.totalSettled, due.summary.paidTotal);
    assert.equal(due.paymentBreakdown.byMode[3].amount, 50);

    const empty = expectStatus(await user.get(`${path}?fromDate=2020-01-01&toDate=2020-01-31`), 200);
    assert.deepEqual(empty.paymentBreakdown.byMode.map((row: any) => [row.mode, row.receiptCount, row.amount]), [
      ["cash", 0, 0],
      ["upi", 0, 0],
      ["card", 0, 0],
      ["bank", 0, 0],
    ]);
    assert.equal(empty.paymentBreakdown.totalSettled, 0);
    assert.equal(expectStatus(await user.get(`${shop.path}/reports/purchases?${NOVEMBER}`), 200).paymentBreakdown, undefined);

    const file = await raw(user, "GET", `${path}/export?format=xlsx&${NOVEMBER}&customerId=${customer.id}`);
    assert.equal(file.status, 200);
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(file.bytes as any);
    const sheet = workbook.worksheets[0];
    const values = (row: number) => (sheet.getRow(row).values as unknown[]).slice(1, 4);
    const title = 5 + 3 + 1 + 2;
    assert.equal(sheet.getRow(title).getCell(1).value, "Payments against these invoices");
    assert.deepEqual(values(title + 1), ["Mode", "Receipts", "Amount"]);
    assert.deepEqual(values(title + 2), ["Cash", 2, 690]);
    assert.deepEqual(values(title + 6), ["Credit applied", 1, note.grandTotal]);
    assert.equal(sheet.getRow(title + 7).getCell(1).value, "Total paid");
    assert.equal(sheet.getRow(title + 7).getCell(3).value, mine.summary.paidTotal);
    assert.equal(sheet.rowCount, title + 7);
    const pdf = await raw(user, "GET", `${path}/export?format=pdf&${NOVEMBER}`);
    assert.equal(pdf.status, 200);
    assert.equal(pdf.bytes.subarray(0, 5).toString(), "%PDF-");
  });
});
