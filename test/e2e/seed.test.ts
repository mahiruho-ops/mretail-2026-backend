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
