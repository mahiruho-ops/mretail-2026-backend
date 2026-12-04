import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { ACCESS_COOKIE, FAKE_AUTH_URL, LIMITED_API_URL, client, createShop, expectError, expectStatus, newUser } from "./helpers.ts";

// Runs against the API started with limits anon=3, user=5, post=2 per minute. Tests share the
// anonymous IP counter, so the anonymous test runs last.

async function verifyCalls(): Promise<number> {
  const response = await fetch(`${FAKE_AUTH_URL}/__calls`);
  return ((await response.json()) as { verifyCalls: number }).verifyCalls;
}

test("user limit: the sixth request in a minute gets 429 with Retry-After", async () => {
  const user = newUser(LIMITED_API_URL);
  for (let i = 0; i < 5; i += 1) expectStatus(await user.get("/me"), 200);
  const limited = await user.get("/me");
  expectError(limited, 429);
  assert.ok(Number(limited.headers.get("retry-after")) > 0);
  expectStatus(await newUser(LIMITED_API_URL).get("/me"), 200);
});

test("post limit: document posts have their own smaller bucket", async () => {
  const user = newUser(LIMITED_API_URL);
  const shop = await createShop(user);
  expectError(await user.post(`${shop.path}/sale-invoices/${randomUUID()}/post`), 404);
  expectError(await user.post(`${shop.path}/sale-invoices/${randomUUID()}/post`), 404);
  expectError(await user.post(`${shop.path}/sale-invoices/${randomUUID()}/post`), 429);
  expectStatus(await user.get("/me"), 200);
});

test("anonymous limit: failures by IP, and a bad cookie past the limit never reaches auth", async () => {
  const anonymous = client(LIMITED_API_URL, null);
  for (let i = 0; i < 3; i += 1) expectError(await anonymous.get("/me"), 401);
  expectError(await anonymous.get("/me"), 429);

  const before = await verifyCalls();
  expectError(await client(LIMITED_API_URL, `${ACCESS_COOKIE}=bad-token`).get("/me"), 429);
  assert.equal(await verifyCalls(), before, "a blocked IP must not call the auth service");

  expectError(await client(LIMITED_API_URL, null).get("/health"), 429);
});
