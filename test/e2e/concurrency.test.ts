import assert from "node:assert/strict";
import { describe, test } from "node:test";
import pg from "pg";
import { DAY, createParty, createProduct, createShop, expectError, expectStatus, lotQty, newUser, postedOpeningStock } from "./helpers.ts";

const databaseUrl = process.env.TEST_DATABASE_URL;
if (!databaseUrl) throw new Error("TEST_DATABASE_URL is not set; run the suite with npm run test:e2e");

async function shopWithLot(qty: number) {
  const user = newUser();
  const shop = await createShop(user);
  const product = await createProduct(user, shop);
  const customer = await createParty(user, shop, "customers");
  const opening = await postedOpeningStock(user, shop, [{ productId: product.id, unitId: shop.piece, qty, unitCost: 50 }]);
  const draft = async (n: number) =>
    expectStatus(await user.post(`${shop.path}/sale-invoices`, { customerId: customer.id, docDate: DAY, lines: [{ productId: product.id, unitId: shop.piece, qty: n, rate: 112 }] }), 201);
  return { user, shop, lotId: opening.lots[0].id as string, draft };
}

async function waitForLockWait(db: pg.Client): Promise<void> {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const waiting = await db.query("SELECT 1 FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND pid <> pg_backend_pid()");
    if (waiting.rows.length > 0) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error("the API never waited for the lot lock");
}

describe("a lot used up by another post after the draft was saved", () => {
  async function twoLots(laterGst: number) {
    const user = newUser();
    const shop = await createShop(user);
    const product = await createProduct(user, shop, { gstPercent: 12 });
    const customer = await createParty(user, shop, "customers");
    const opening = await postedOpeningStock(user, shop, [
      { productId: product.id, unitId: shop.piece, qty: 5, unitCost: 50, expiryDate: "2027-01-31" },
      { productId: product.id, unitId: shop.piece, qty: 10, unitCost: 50, expiryDate: "2027-06-30", gstPercent: laterGst },
    ]);
    const [early, later] = opening.lines.map((line: any) => opening.lots.find((lot: any) => lot.openingStockLineId === line.id).id as string);
    const lines = [{ productId: product.id, unitId: shop.piece, qty: 4, rate: 112 }];
    const draft = async () => expectStatus(await user.post(`${shop.path}/sale-invoices`, { customerId: customer.id, docDate: DAY, lines }), 201);
    return { user, shop, early, later, lines, draft };
  }

  test("moves the missing quantity to another lot with the same GST, and the total does not change", async () => {
    const { user, shop, early, later, draft } = await twoLots(12);
    const first = await draft();
    const second = await draft();
    assert.equal(second.lines[0].lotId, early);
    expectStatus(await user.post(`${shop.path}/sale-invoices/${first.id}/post`), 200);

    const posted = expectStatus(await user.post(`${shop.path}/sale-invoices/${second.id}/post`), 200);
    assert.equal(posted.grandTotal, second.grandTotal);
    assert.equal(posted.cgstTotal, second.cgstTotal);
    assert.deepEqual(
      posted.lines.map((line: any) => [line.lotId, line.qty]).sort(),
      [[early, 1], [later, 3]].sort(),
    );
    assert.equal(await lotQty(user, shop, early), 0);
    assert.equal(await lotQty(user, shop, later), 7);
  });

  test("refuses when the other lot has a different GST; saving the draft again re-picks and shows the new tax split", async () => {
    const { user, shop, early, later, lines, draft } = await twoLots(5);
    const first = await draft();
    const second = await draft();
    expectStatus(await user.post(`${shop.path}/sale-invoices/${first.id}/post`), 200);

    expectError(await user.post(`${shop.path}/sale-invoices/${second.id}/post`), 400, /save the draft again/);
    assert.equal(expectStatus(await user.get(`${shop.path}/sale-invoices/${second.id}`), 200).status, "draft");
    assert.equal(await lotQty(user, shop, early), 1);

    const resaved = expectStatus(await user.patch(`${shop.path}/sale-invoices/${second.id}`, { lines }), 200);
    assert.notEqual(resaved.cgstTotal, second.cgstTotal);
    expectStatus(await user.post(`${shop.path}/sale-invoices/${second.id}/post`), 200);
    assert.equal(await lotQty(user, shop, early), 0);
    assert.equal(await lotQty(user, shop, later), 7);
  });
});

describe("concurrent posts", () => {
  test("two sales posted at once on one lot: one wins, the other is refused, stock never goes negative", async () => {
    const { user, shop, lotId, draft } = await shopWithLot(10);
    const [a, b] = [await draft(7), await draft(7)];
    const results = await Promise.all([a, b].map((sale) => user.post(`${shop.path}/sale-invoices/${sale.id}/post`)));
    assert.deepEqual(results.map((res) => res.status).sort(), [200, 400]);
    expectError(results.find((res) => res.status === 400)!, 400, /not enough stock/);
    assert.equal(await lotQty(user, shop, lotId), 3);
  });

  test("a deadlock aborts the post with 409 and saves nothing", async () => {
    const { user, shop, lotId, draft } = await shopWithLot(10);
    const sale = await draft(2);
    const db = new pg.Client({ connectionString: databaseUrl });
    await db.connect();
    try {
      await db.query("BEGIN");
      await db.query("SELECT id FROM stock_lots WHERE id = $1 FOR UPDATE", [lotId]);
      // The post locks the draft invoice, then blocks on the lot held here.
      const posting = user.post(`${shop.path}/sale-invoices/${sale.id}/post`);
      await waitForLockWait(db);
      const ours = db.query("SELECT id FROM sale_invoices WHERE id = $1 FOR UPDATE", [sale.id]).catch((error: unknown) => error);
      const res = await posting;
      await ours;
      await db.query("ROLLBACK");
      expectError(res, 409, /try again/);
    } finally {
      await db.end();
    }
    assert.equal(expectStatus(await user.get(`${shop.path}/sale-invoices/${sale.id}`), 200).status, "draft");
    assert.equal(await lotQty(user, shop, lotId), 10);
    expectStatus(await user.post(`${shop.path}/sale-invoices/${sale.id}/post`), 200);
    assert.equal(await lotQty(user, shop, lotId), 8);
  });
});
