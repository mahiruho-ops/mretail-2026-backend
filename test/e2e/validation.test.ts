import { describe, test } from "node:test";
import { DAY, createParty, createProduct, createShop, expectError, expectStatus, newUser, postedOpeningStock } from "./helpers.ts";

describe("unknown fields", () => {
  test("masters reject fields they do not know, so typos are not silently dropped", async () => {
    const user = newUser();
    const shop = await createShop(user);
    expectError(await user.patch(shop.path, { legalNmae: "Typo" }), 400, /unknown field legalNmae/);
    expectError(await user.post(`${shop.path}/units`, { name: "box", code: "BOX", baseUnitId: shop.piece, factor: 10, colour: "red" }), 400, /unknown field colour/);
    expectError(
      await user.post(`${shop.path}/products`, { type: "physical", name: "X", sku: "X-1", unitId: shop.piece, hsn: "3004", gstPercent: 12, mrp: 10 }),
      400,
      /unknown field mrp/,
    );
    const product = await createProduct(user, shop);
    expectError(await user.patch(`${shop.path}/products/${product.id}`, { gst: 5 }), 400, /unknown field gst/);
    expectError(await user.post(`${shop.path}/customers`, { name: "A", email: "a@b.c" }), 400, /unknown field email/);
    const supplier = await createParty(user, shop, "suppliers");
    expectError(await user.patch(`${shop.path}/suppliers/${supplier.id}`, { gstNo: "x" }), 400, /unknown field gstNo/);
  });

  test("documents name the nested line, receipt, or payment that has the unknown field", async () => {
    const user = newUser();
    const shop = await createShop(user);
    const product = await createProduct(user, shop);
    const customer = await createParty(user, shop, "customers");
    const supplier = await createParty(user, shop, "suppliers");
    await postedOpeningStock(user, shop, [{ productId: product.id, unitId: shop.piece, qty: 10, unitCost: 50 }]);
    const line = { productId: product.id, unitId: shop.piece, qty: 1, rate: 112 };

    expectError(await user.post(`${shop.path}/sale-invoices`, { customerId: customer.id, docDate: DAY, lines: [line], discount: 5 }), 400, /unknown field discount/);
    expectError(
      await user.post(`${shop.path}/sale-invoices`, { customerId: customer.id, docDate: DAY, lines: [line, { ...line, disc: 5 }] }),
      400,
      /unknown field lines\[1\]\.disc/,
    );
    expectError(
      await user.post(`${shop.path}/sale-invoices`, { customerId: customer.id, docDate: DAY, lines: [line], receipts: [{ mode: "cash", amount: 10, ref: "x" }] }),
      400,
      /unknown field receipts\[0\]\.ref/,
    );
    expectError(
      await user.post(`${shop.path}/purchase-bills`, { supplierId: supplier.id, docDate: DAY, lines: [line], payments: [{ mode: "cash", amount: 10, chequeNo: "1" }] }),
      400,
      /unknown field payments\[0\]\.chequeNo/,
    );
    expectError(
      await user.post(`${shop.path}/opening-stocks`, { docDate: DAY, lines: [{ productId: product.id, unitId: shop.piece, qty: 1, unitCost: 1, sellingPrice: 2 }] }),
      400,
      /unknown field lines\[0\]\.sellingPrice/,
    );
  });
});

describe("documents against a draft source", () => {
  test("receipts, credit notes, payments and debit notes need a posted invoice or bill", async () => {
    const user = newUser();
    const shop = await createShop(user);
    const product = await createProduct(user, shop);
    const customer = await createParty(user, shop, "customers");
    const supplier = await createParty(user, shop, "suppliers");
    await postedOpeningStock(user, shop, [{ productId: product.id, unitId: shop.piece, qty: 10, unitCost: 50 }]);

    const invoice = expectStatus(
      await user.post(`${shop.path}/sale-invoices`, { customerId: customer.id, docDate: DAY, lines: [{ productId: product.id, unitId: shop.piece, qty: 1, rate: 112 }] }),
      201,
    );
    expectError(await user.post(`${shop.path}/receipts`, { saleInvoiceId: invoice.id, docDate: DAY, mode: "cash", amount: 10 }), 400, /posted sale invoice/);
    expectError(
      await user.post(`${shop.path}/credit-notes`, { saleInvoiceId: invoice.id, docDate: DAY, lines: [{ saleLineId: invoice.lines[0].id, qty: 1 }] }),
      400,
      /posted sale invoice/,
    );

    const bill = expectStatus(
      await user.post(`${shop.path}/purchase-bills`, { supplierId: supplier.id, docDate: DAY, lines: [{ productId: product.id, unitId: shop.piece, qty: 1, rate: 100 }] }),
      201,
    );
    expectError(await user.post(`${shop.path}/payments`, { purchaseBillId: bill.id, docDate: DAY, mode: "cash", amount: 10 }), 400, /posted purchase bill/);
    expectError(
      await user.post(`${shop.path}/debit-notes`, { purchaseBillId: bill.id, docDate: DAY, lines: [{ purchaseLineId: bill.lines[0].id, qty: 1 }] }),
      400,
      /posted purchase bill/,
    );
  });
});
