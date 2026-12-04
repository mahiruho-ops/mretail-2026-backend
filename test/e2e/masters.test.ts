import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { DAY, createParty, createProduct, createShop, expectError, expectStatus, gstin, newUser } from "./helpers.ts";

describe("new shop defaults", () => {
  test("base units piece, kg, ltr and one Cash customer are created", async () => {
    const user = newUser();
    const shop = await createShop(user);
    const units = expectStatus(await user.get(`${shop.path}/units`), 200);
    assert.deepEqual(
      units.filter((unit: any) => unit.baseUnitId === null).map((unit: any) => [unit.name, unit.factor]).sort(),
      [["kg", 1], ["ltr", 1], ["piece", 1]],
    );
    const customers = expectStatus(await user.get(`${shop.path}/customers`), 200);
    assert.equal(customers.total, 1);
    assert.equal(customers.items[0].name, "Cash");
    assert.equal(customers.items[0].isCash, true);
  });

  test("tax mode defaults are retail inclusive and wholesale exclusive", async () => {
    const user = newUser();
    const shop = await createShop(user);
    const company = expectStatus(await user.get(shop.path), 200);
    assert.equal(company.retailTaxMode, "inclusive");
    assert.equal(company.wholesaleTaxMode, "exclusive");
  });
});

describe("units", () => {
  test("a derived unit points at a base unit with a factor", async () => {
    const user = newUser();
    const shop = await createShop(user);
    const box = expectStatus(await user.post(`${shop.path}/units`, { name: "12 piece box", code: "BOX12", baseUnitId: shop.piece, factor: 12 }), 201);
    assert.equal(box.factor, 12);
    expectError(await user.post(`${shop.path}/units`, { name: "crate", code: "CRT", baseUnitId: box.id, factor: 2 }), 400);
    expectError(await user.post(`${shop.path}/units`, { name: "12 piece box", code: "B2", baseUnitId: shop.piece, factor: 12 }), 409);
    expectError(await user.patch(`${shop.path}/units/${box.id}`, { factor: 6 }), 400);
  });

  test("list filters by base unit and active flag", async () => {
    const user = newUser();
    const shop = await createShop(user);
    const box = expectStatus(await user.post(`${shop.path}/units`, { name: "box", code: "BOX", baseUnitId: shop.piece, factor: 10 }), 201);
    const strip = expectStatus(await user.post(`${shop.path}/units`, { name: "strip", code: "STRIP", baseUnitId: shop.piece, factor: 5 }), 201);
    await user.post(`${shop.path}/units`, { name: "sack", code: "SACK", baseUnitId: shop.kg, factor: 25 });
    expectStatus(await user.patch(`${shop.path}/units/${strip.id}`, { isActive: false }), 200);

    const ids = (res: any) => expectStatus(res, 200).map((unit: any) => unit.id);
    assert.deepEqual(ids(await user.get(`${shop.path}/units?baseUnitId=${shop.piece}`)), [shop.piece, box.id, strip.id]);
    assert.deepEqual(ids(await user.get(`${shop.path}/units?baseUnitId=${shop.piece}&isActive=true`)), [shop.piece, box.id]);
    assert.deepEqual(ids(await user.get(`${shop.path}/units?isActive=false`)), [strip.id]);
    expectError(await user.get(`${shop.path}/units?baseUnitId=nope`), 400);
    expectError(await user.get(`${shop.path}/units?isActive=yes`), 400);
  });
});

describe("products", () => {
  test("service cannot track batch or expiry", async () => {
    const user = newUser();
    const shop = await createShop(user);
    expectError(
      await user.post(`${shop.path}/products`, { type: "service", name: "Repair", sku: "SRV", unitId: shop.piece, hsn: "9987", gstPercent: 18, trackBatch: true }),
      400,
    );
  });

  test("GST must be a slab, the unit must be a base unit, and SKU is unique per shop", async () => {
    const user = newUser();
    const shop = await createShop(user);
    const box = expectStatus(await user.post(`${shop.path}/units`, { name: "box", code: "BOX", baseUnitId: shop.piece, factor: 10 }), 201);
    expectError(await user.post(`${shop.path}/products`, { type: "physical", name: "A", sku: "A1", unitId: shop.piece, hsn: "3004", gstPercent: 7 }), 400);
    expectError(await user.post(`${shop.path}/products`, { type: "physical", name: "A", sku: "A1", unitId: box.id, hsn: "3004", gstPercent: 5 }), 400);
    await createProduct(user, shop, { sku: "DUP" });
    expectError(await user.post(`${shop.path}/products`, { type: "physical", name: "B", sku: "DUP", unitId: shop.piece, hsn: "3004", gstPercent: 5 }), 409);

    const other = await createShop(user);
    await createProduct(user, other, { sku: "DUP" });
  });

  test("list supports search, filters and pagination", async () => {
    const user = newUser();
    const shop = await createShop(user);
    await createProduct(user, shop, { name: "Paracetamol 500", sku: "PCM500", trackBatch: true });
    await createProduct(user, shop, { name: "Paracetamol 650", sku: "PCM650" });
    await createProduct(user, shop, { type: "service", name: "Delivery", sku: "DLV", gstPercent: 18 });

    const search = expectStatus(await user.get(`${shop.path}/products?search=paracet`), 200);
    assert.equal(search.total, 2);
    const services = expectStatus(await user.get(`${shop.path}/products?type=service`), 200);
    assert.equal(services.total, 1);
    const batch = expectStatus(await user.get(`${shop.path}/products?trackBatch=true`), 200);
    assert.equal(batch.items[0].sku, "PCM500");
    const page = expectStatus(await user.get(`${shop.path}/products?limit=2&offset=2`), 200);
    assert.equal(page.total, 3);
    assert.equal(page.items.length, 1);
  });

  test("type, unit and turning tracking on are locked once a product is on a document", async () => {
    const user = newUser();
    const shop = await createShop(user);
    const product = await createProduct(user, shop);
    const path = `${shop.path}/products/${product.id}`;

    expectStatus(await user.patch(path, { trackExpiry: true }), 200);
    expectStatus(await user.patch(path, { trackExpiry: false }), 200);

    expectStatus(
      await user.post(`${shop.path}/opening-stocks`, { docDate: DAY, lines: [{ productId: product.id, unitId: shop.piece, qty: 1, unitCost: 10 }] }),
      201,
    );

    expectError(await user.patch(path, { unitId: shop.kg }), 400, /unit cannot change/);
    expectError(await user.patch(path, { type: "service" }), 400, /type cannot change/);
    expectError(await user.patch(path, { trackBatch: true }), 400, /batch tracking/);
    expectError(await user.patch(path, { trackExpiry: true }), 400, /expiry tracking/);
    const renamed = expectStatus(await user.patch(path, { name: "Renamed", gstPercent: 18 }), 200);
    assert.equal(renamed.name, "Renamed");
  });
});

describe("parties", () => {
  test("customer GSTIN is optional and unique per shop; isCash cannot be set", async () => {
    const user = newUser();
    const shop = await createShop(user);
    await createParty(user, shop, "customers");
    const withGstin = await createParty(user, shop, "customers", { gstin: "27ABCDE1234F1Z0" });
    assert.equal(withGstin.gstin, "27ABCDE1234F1Z0");
    expectError(await user.post(`${shop.path}/customers`, { name: "Dup", stateCode: "27", gstin: "27ABCDE1234F1Z0" }), 409);
    expectError(await user.post(`${shop.path}/customers`, { name: "Fake cash", isCash: true }), 400);
  });

  test("the cash customer stays active and has no GSTIN or state, but name, phone and address can change", async () => {
    const user = newUser();
    const shop = await createShop(user);
    const cash = `${shop.path}/customers/${shop.cashCustomerId}`;
    expectError(await user.patch(cash, { isActive: false }), 400);
    expectError(await user.patch(cash, { gstin: gstin("27"), stateCode: "27" }), 400, /cash customer has no GSTIN/);
    expectError(await user.patch(cash, { stateCode: "27" }), 400, /cash customer has no GSTIN/);
    const renamed = expectStatus(await user.patch(cash, { name: "Walk-in", phone: "9800000000", address: "Counter", stateCode: null }), 200);
    assert.equal(renamed.name, "Walk-in");
    assert.equal(renamed.stateCode, null);
  });

  for (const kind of ["customers", "suppliers"] as const) {
    test(`${kind}: GSTIN needs a valid check character and a matching stateCode`, async () => {
      const user = newUser();
      const shop = await createShop(user);
      const valid = gstin("27");
      const typo = valid.slice(0, 14) + (valid[14] === "A" ? "B" : "A");
      const create = (fields: Record<string, unknown>) => user.post(`${shop.path}/${kind}`, { name: "Party", ...fields });
      expectError(await create({ stateCode: "27", gstin: typo }), 400, /check character/);
      expectError(await create({ stateCode: "27", gstin: gstin("29") }), 400, /must match stateCode/);
      expectError(await create({ gstin: valid }), 400, /stateCode is required/);
      const party = expectStatus(await create({ stateCode: "27", gstin: valid.toLowerCase() }), 201);
      assert.equal(party.gstin, valid);

      const path = `${shop.path}/${kind}/${party.id}`;
      expectError(await user.patch(path, { stateCode: "29" }), 400, /must match stateCode/);
      expectError(await user.patch(path, { stateCode: null }), 400, /stateCode is required/);
      expectError(await user.patch(path, { gstin: gstin("29") }), 400, /must match stateCode/);
      expectStatus(await user.patch(path, { stateCode: "29", stateName: "Karnataka", gstin: gstin("29") }), 200);
      expectStatus(await user.patch(path, { gstin: null, stateCode: null }), 200);
    });
  }

  test("suppliers list and search", async () => {
    const user = newUser();
    const shop = await createShop(user);
    await createParty(user, shop, "suppliers", { name: "Alpha Pharma" });
    await createParty(user, shop, "suppliers", { name: "Beta Traders" });
    const found = expectStatus(await user.get(`${shop.path}/suppliers?search=alpha`), 200);
    assert.equal(found.total, 1);
  });
});

describe("company GSTIN", () => {
  test("company GSTIN needs a valid check character and must match the company state", async () => {
    const user = newUser();
    expectError(await user.post("/companies", { legalName: "X", stateCode: "27", stateName: "Maharashtra", gstin: gstin("29") }), 400, /must match stateCode/);
    const valid = gstin("27");
    const typo = valid.slice(0, 14) + (valid[14] === "A" ? "B" : "A");
    expectError(await user.post("/companies", { legalName: "X", stateCode: "27", stateName: "Maharashtra", gstin: typo }), 400, /check character/);
    const shop = await createShop(user);
    expectError(await user.patch(shop.path, { stateCode: "29" }), 400, /must match stateCode/);
    expectError(await user.patch(shop.path, { gstin: gstin("29") }), 400, /must match stateCode/);
    expectStatus(await user.patch(shop.path, { stateCode: "29", stateName: "Karnataka", gstin: gstin("29") }), 200);
  });
});

describe("HSN", () => {
  test("HSN is required as 4, 6 or 8 digits on goods and services, and line overrides cannot blank it", async () => {
    const user = newUser();
    const shop = await createShop(user);
    const base = { name: "Item", unitId: shop.piece, gstPercent: 12 };
    for (const type of ["physical", "service"]) {
      expectError(await user.post(`${shop.path}/products`, { ...base, type, sku: `${type}-1` }), 400, /hsn must be/);
      expectError(await user.post(`${shop.path}/products`, { ...base, type, sku: `${type}-2`, hsn: "" }), 400, /hsn must be/);
      expectError(await user.post(`${shop.path}/products`, { ...base, type, sku: `${type}-3`, hsn: "30041" }), 400, /hsn must be/);
    }
    const product = expectStatus(await user.post(`${shop.path}/products`, { ...base, type: "physical", sku: "P-OK", hsn: "30049099" }), 201);
    expectError(await user.patch(`${shop.path}/products/${product.id}`, { hsn: "" }), 400, /hsn must be/);

    const line = { productId: product.id, unitId: shop.piece, qty: 1, unitCost: 10 };
    expectError(await user.post(`${shop.path}/opening-stocks`, { docDate: DAY, lines: [{ ...line, hsn: "" }] }), 400, /hsn must be/);
    const opening = expectStatus(await user.post(`${shop.path}/opening-stocks`, { docDate: DAY, lines: [{ ...line, hsn: "3004" }] }), 201);
    assert.equal(opening.lines[0].hsn, "3004");
    const supplier = await createParty(user, shop, "suppliers");
    expectError(
      await user.post(`${shop.path}/purchase-bills`, { supplierId: supplier.id, docDate: DAY, lines: [{ productId: product.id, unitId: shop.piece, qty: 1, rate: 10, hsn: "" }] }),
      400,
      /hsn must be/,
    );
  });
});
