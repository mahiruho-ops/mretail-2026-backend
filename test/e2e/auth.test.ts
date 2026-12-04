import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { describe, test } from "node:test";
import { REFRESH_COOKIE } from "./fake-auth.ts";
import { ACCESS_COOKIE, API_URL, client, createProduct, createShop, expectError, expectStatus, newUser } from "./helpers.ts";

describe("authentication", () => {
  test("health is open", async () => {
    const body = expectStatus(await client(API_URL, null).get("/health"), 200);
    assert.equal(body.status, "ok");
  });

  test("no cookie is 401", async () => {
    expectError(await client(API_URL, null).get("/me"), 401);
  });

  test("an unknown token is 401", async () => {
    expectError(await client(API_URL, `${ACCESS_COOKIE}=garbage`).get("/me"), 401);
  });

  test("a valid session returns the auth user", async () => {
    const user = newUser();
    const me = expectStatus(await user.get("/me"), 200);
    assert.equal(me.id, user.userId);
    assert.match(me.email, /@test\.local$/);
  });

  test("an expired token is refreshed once and the new cookie is forwarded", async () => {
    const id = randomUUID();
    const res = await client(API_URL, `${ACCESS_COOKIE}=expired-${id}; ${REFRESH_COOKIE}=${id}`).get("/me");
    const me = expectStatus(res, 200);
    assert.equal(me.id, id);
    assert.match(res.headers.get("set-cookie") ?? "", new RegExp(`${ACCESS_COOKIE}=t-${id}`));
  });

  test("an expired token without a refresh cookie is 401", async () => {
    expectError(await client(API_URL, `${ACCESS_COOKIE}=expired-${randomUUID()}`).get("/me"), 401);
  });

  test("a refresh cookie alone (the browser dropped the expired access cookie) is refreshed", async () => {
    const id = randomUUID();
    const res = await client(API_URL, `${REFRESH_COOKIE}=${id}`).get("/me");
    assert.equal(expectStatus(res, 200).id, id);
    assert.match(res.headers.get("set-cookie") ?? "", new RegExp(`${ACCESS_COOKIE}=t-${id}`));
  });

  test("other cookies without an access or refresh cookie are 401", async () => {
    expectError(await client(API_URL, "theme=dark").get("/me"), 401);
  });
});

describe("shop membership", () => {
  test("a new user has no shops, creates one and becomes owner", async () => {
    const user = newUser();
    assert.deepEqual(expectStatus(await user.get("/companies"), 200), []);
    const shop = await createShop(user);
    const companies = expectStatus(await user.get("/companies"), 200);
    assert.equal(companies.length, 1);
    assert.equal(companies[0].id, shop.id);
    assert.equal(companies[0].role, "owner");
  });

  test("the same user can own a second shop", async () => {
    const user = newUser();
    await createShop(user);
    await createShop(user);
    assert.equal(expectStatus(await user.get("/companies"), 200).length, 2);
  });

  test("another user cannot see or write into a shop they are not a member of", async () => {
    const owner = newUser();
    const stranger = newUser();
    const shop = await createShop(owner);
    const product = await createProduct(owner, shop);

    assert.deepEqual(expectStatus(await stranger.get("/companies"), 200), []);
    expectError(await stranger.get(shop.path), 404);
    expectError(await stranger.get(`${shop.path}/products`), 404);
    expectError(await stranger.get(`${shop.path}/products/${product.id}`), 404);
    expectError(await stranger.post(`${shop.path}/products`, { type: "physical", name: "x", sku: "x", unitId: shop.piece, gstPercent: 0 }), 404);
    expectError(await stranger.patch(shop.path, { legalName: "taken" }), 404);
  });

  test("a duplicate GSTIN is 409", async () => {
    const user = newUser();
    const shop = expectStatus(await user.get(`${(await createShop(user)).path}`), 200);
    expectError(
      await user.post("/companies", { legalName: "Copy", stateCode: "27", stateName: "Maharashtra", gstin: shop.gstin }),
      409,
    );
  });
});
