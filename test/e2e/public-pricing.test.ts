import assert from "node:assert/strict";
import { after, test } from "node:test";
import { API_URL, adminUser, expectStatus } from "./helpers.ts";

type Pricing = {
  currency: string;
  trialEnabled: boolean;
  trialDays: number;
  plans: Array<Record<string, unknown>>;
};

const landing = "https://mretail.mchatbot.ai";
let restore: { trialEnabled: boolean; trialDays: number } | null = null;

after(async () => {
  if (restore) expectStatus(await adminUser().patch("/admin/billing/settings", restore), 200);
});

async function pricing(headers: Record<string, string> = {}): Promise<{ response: Response; body: Pricing }> {
  const response = await fetch(`${API_URL}/public/pricing`, { headers });
  assert.equal(response.status, 200);
  return { response, body: (await response.json()) as Pricing };
}

test("public pricing needs no sign-in and lists the seeded plan without seller details", async () => {
  const { response, body } = await pricing();
  assert.equal(response.headers.get("cache-control"), "public, max-age=300");
  assert.equal(body.currency, "INR");
  assert.equal(typeof body.trialEnabled, "boolean");
  assert.equal(typeof body.trialDays, "number");
  const plan = body.plans.find((item) => item.code === "annual_standard");
  assert.deepEqual(plan, {
    code: "annual_standard",
    name: "mRetail Annual",
    description: "Full access for 1 business for 1 year",
    isDefault: true,
    amountPaise: 1200000,
    taxPercent: 18,
    intervalUnit: "year",
    intervalCount: 1,
  });
  assert.deepEqual(Object.keys(body).sort(), ["currency", "plans", "trialDays", "trialEnabled"]);
});

test("trial changes in admin settings show up at once", async () => {
  const admin = adminUser();
  const before = expectStatus(await admin.get("/admin/billing/settings"), 200);
  restore = { trialEnabled: before.trialEnabled, trialDays: before.trialDays };
  const next = { trialEnabled: !before.trialEnabled, trialDays: before.trialDays === 7 ? 9 : 7 };
  expectStatus(await admin.patch("/admin/billing/settings", next), 200);
  const { body } = await pricing();
  assert.equal(body.trialEnabled, next.trialEnabled);
  assert.equal(body.trialDays, next.trialDays);
  expectStatus(await admin.patch("/admin/billing/settings", restore), 200);
  restore = null;
});

test("the landing site can read public pricing cross-origin, and other routes stay closed to it", async () => {
  const { response } = await pricing({ origin: landing });
  assert.equal(response.headers.get("access-control-allow-origin"), "*");
  assert.equal(response.headers.get("access-control-allow-credentials"), null);

  const preflight = await fetch(`${API_URL}/public/pricing`, {
    method: "OPTIONS",
    headers: { origin: landing, "access-control-request-method": "GET" },
  });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get("access-control-allow-origin"), "*");

  const health = await fetch(`${API_URL}/health`, { headers: { origin: landing } });
  assert.equal(health.headers.get("access-control-allow-origin"), null);
});
