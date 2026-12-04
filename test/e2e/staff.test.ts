import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { DAY, createParty, createProduct, createShop, expectError, expectStatus, newUser, postedOpeningStock } from "./helpers.ts";

describe("staff", () => {
  test("staff records can be added, searched, renamed, and deactivated, with unique active names", async () => {
    const user = newUser();
    const shop = await createShop(user);
    const asha = expectStatus(await user.post(`${shop.path}/staff`, { name: "  Asha Patil ", phone: "9866666666" }), 201);
    assert.equal(asha.name, "Asha Patil");
    assert.equal(asha.isActive, true);
    const ravi = expectStatus(await user.post(`${shop.path}/staff`, { name: "Ravi" }), 201);
    assert.equal(ravi.phone, "");

    expectError(await user.post(`${shop.path}/staff`, { name: "asha patil" }), 409, /already exists/);
    expectError(await user.post(`${shop.path}/staff`, { name: " " }), 400, /name is required/);
    expectError(await user.post(`${shop.path}/staff`, { name: "X", role: "cashier" }), 400, /unknown field role/);
    expectError(await user.post(`${shop.path}/staff`, { name: "X", isActive: "yes" }), 400, /isActive must be true or false/);
    const parked = expectStatus(await user.post(`${shop.path}/staff`, { name: "Ravi", isActive: false }), 201);
    assert.equal(parked.isActive, false);
    expectError(await user.patch(`${shop.path}/staff/${ravi.id}`, { isActive: "no" }), 400, /isActive/);
    expectError(await user.patch(`${shop.path}/staff/${ravi.id}`, {}), 400, /No fields/);

    const found = expectStatus(await user.get(`${shop.path}/staff?search=9866`), 200);
    assert.deepEqual(found.items.map((item: any) => item.id), [asha.id]);

    expectStatus(await user.patch(`${shop.path}/staff/${asha.id}`, { isActive: false }), 200);
    const active = expectStatus(await user.get(`${shop.path}/staff?isActive=true`), 200);
    assert.deepEqual(active.items.map((item: any) => item.id), [ravi.id]);

    const newAsha = expectStatus(await user.post(`${shop.path}/staff`, { name: "Asha Patil" }), 201);
    expectError(await user.patch(`${shop.path}/staff/${asha.id}`, { isActive: true }), 409, /already exists/);
    expectStatus(await user.patch(`${shop.path}/staff/${newAsha.id}`, { name: "Asha P" }), 200);
    expectStatus(await user.patch(`${shop.path}/staff/${asha.id}`, { isActive: true }), 200);

    const stranger = newUser();
    expectError(await stranger.get(`${shop.path}/staff`), 404);
    expectError(await stranger.get(`${shop.path}/staff/${asha.id}`), 404);
    const otherShop = await createShop(user);
    expectError(await user.get(`${otherShop.path}/staff/${asha.id}`), 404);
  });

  test("a sale draft can set, change, and clear its staff; posting copies the name and fixes it", async () => {
    const user = newUser();
    const shop = await createShop(user);
    const product = await createProduct(user, shop);
    await postedOpeningStock(user, shop, [{ productId: product.id, unitId: shop.piece, qty: 10, unitCost: 50 }]);
    const customer = await createParty(user, shop, "customers");
    const asha = expectStatus(await user.post(`${shop.path}/staff`, { name: "Asha" }), 201);
    const ravi = expectStatus(await user.post(`${shop.path}/staff`, { name: "Ravi" }), 201);
    const gone = expectStatus(await user.post(`${shop.path}/staff`, { name: "Gone" }), 201);
    expectStatus(await user.patch(`${shop.path}/staff/${gone.id}`, { isActive: false }), 200);
    const otherShop = await createShop(user);
    const outsider = expectStatus(await user.post(`${otherShop.path}/staff`, { name: "Outsider" }), 201);
    const body = (extra: Record<string, unknown>) => ({
      customerId: customer.id,
      docDate: DAY,
      lines: [{ productId: product.id, unitId: shop.piece, qty: 1, rate: 100 }],
      ...extra,
    });

    expectError(await user.post(`${shop.path}/sale-invoices`, body({ staffId: gone.id })), 400, /inactive/);
    expectError(await user.post(`${shop.path}/sale-invoices`, body({ staffId: outsider.id })), 400, /staff member of this shop/);
    expectError(await user.post(`${shop.path}/sale-invoices`, body({ staffId: "abc" })), 400, /staffId must be an id/);

    const untagged = expectStatus(await user.post(`${shop.path}/sale-invoices`, body({})), 201);
    assert.equal(untagged.staffId, null);
    assert.equal(untagged.staffName, null);

    const draft = expectStatus(await user.post(`${shop.path}/sale-invoices`, body({ staffId: asha.id })), 201);
    assert.equal(draft.staffName, "Asha");
    let changed = expectStatus(await user.patch(`${shop.path}/sale-invoices/${draft.id}`, { staffId: ravi.id }), 200);
    assert.equal(changed.staffId, ravi.id);
    assert.equal(changed.staffName, "Ravi");
    changed = expectStatus(await user.patch(`${shop.path}/sale-invoices/${draft.id}`, { staffId: null }), 200);
    assert.equal(changed.staffId, null);
    changed = expectStatus(await user.patch(`${shop.path}/sale-invoices/${draft.id}`, { staffId: asha.id }), 200);

    expectStatus(await user.patch(`${shop.path}/staff/${asha.id}`, { isActive: false }), 200);
    expectError(await user.post(`${shop.path}/sale-invoices/${draft.id}/post`), 400, /inactive; pick another or clear the staff/);
    expectStatus(await user.patch(`${shop.path}/staff/${asha.id}`, { isActive: true }), 200);

    const posted = expectStatus(await user.post(`${shop.path}/sale-invoices/${draft.id}/post`), 200);
    assert.equal(posted.staffName, "Asha");
    expectError(await user.patch(`${shop.path}/sale-invoices/${draft.id}`, { staffId: ravi.id }), 400, /posted sale invoice cannot be changed/);

    expectStatus(await user.patch(`${shop.path}/staff/${asha.id}`, { name: "Asha Renamed", isActive: false }), 200);
    const after = expectStatus(await user.get(`${shop.path}/sale-invoices/${draft.id}`), 200);
    assert.equal(after.staffId, asha.id);
    assert.equal(after.staffName, "Asha");

    const filtered = expectStatus(await user.get(`${shop.path}/sale-invoices?staffId=${asha.id}`), 200);
    assert.deepEqual(
      filtered.items.map((item: any) => [item.id, item.staffName]),
      [[draft.id, "Asha"]],
    );
    expectError(await user.get(`${shop.path}/sale-invoices?staffId=abc`), 400);

    const print = expectStatus(await user.get(`${shop.path}/sale-invoices/${draft.id}/print`), 200);
    assert.equal(print.staffName, "Asha");
  });
});
