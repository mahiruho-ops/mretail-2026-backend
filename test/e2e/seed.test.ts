import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { ACCESS_COOKIE, API_URL, expectStatus, newUser } from "./helpers.ts";

test("the seed script builds a demo shop through the API", async () => {
  const userId = randomUUID();
  const result = spawnSync(process.execPath, ["--experimental-strip-types", "scripts/seed.ts"], {
    env: { ...process.env, SEED_API_URL: API_URL, SEED_COOKIE: `t-${userId}`, AUTH_ACCESS_COOKIE: ACCESS_COOKIE },
    encoding: "utf8",
  });
  assert.equal(result.status, 0, result.stderr || result.stdout);

  const user = newUser(API_URL, userId);
  const shops = expectStatus(await user.get("/companies"), 200);
  assert.equal(shops.length, 1);
  const path = `/companies/${shops[0].id}`;
  const sales = expectStatus(await user.get(`${path}/sale-invoices`), 200);
  assert.deepEqual(sales.items.map((row: any) => row.status).sort(), ["draft", "posted", "posted", "posted"]);
  const balances = expectStatus(await user.get(`${path}/customer-balances?nonZero=true`), 200);
  assert.equal(balances.total, 2);
});

test("the parlour seed script builds a beauty parlour with services, staff and expiry alerts", async () => {
  const userId = randomUUID();
  const result = spawnSync(process.execPath, ["--experimental-strip-types", "scripts/seed-parlour.ts"], {
    env: { ...process.env, SEED_API_URL: API_URL, SEED_COOKIE: `t-${userId}`, AUTH_ACCESS_COOKIE: ACCESS_COOKIE },
    encoding: "utf8",
  });
  assert.equal(result.status, 0, result.stderr || result.stdout);

  const user = newUser(API_URL, userId);
  const shops = expectStatus(await user.get("/companies"), 200);
  const path = `/companies/${shops[0].id}`;
  const services = expectStatus(await user.get(`${path}/products?type=service`), 200);
  assert.equal(services.total, 4);
  const staff = expectStatus(await user.get(`${path}/staff?isActive=true`), 200);
  assert.equal(staff.total, 2);
  const sales = expectStatus(await user.get(`${path}/sale-invoices`), 200);
  assert.deepEqual(sales.items.map((row: any) => row.status).sort(), ["draft", "posted", "posted", "posted"]);
  assert.ok(sales.items.every((row: any) => row.staffName));
  const balances = expectStatus(await user.get(`${path}/customer-balances?nonZero=true`), 200);
  assert.deepEqual(balances.items.map((row: any) => row.balance).sort((a: number, b: number) => a - b), [747, 13880]);
  const board = expectStatus(await user.get(`${path}/dashboard`), 200);
  assert.equal(board.lotAlerts.expiredCount, 1);
  assert.equal(board.lotAlerts.expiringSoonCount, 1);
});
