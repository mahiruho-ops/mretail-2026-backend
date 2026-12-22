import assert from "node:assert/strict";
import { request } from "node:http";
import { test } from "node:test";
import { ACCESS_COOKIE, ADMIN_USER_ID, API_URL, adminUser, createShop, expectStatus, newUser } from "./helpers.ts";

const csp =
  "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'";

test("admin console shell is public and holds no shop data", async () => {
  const admin = adminUser();
  const owner = newUser();
  await createShop(owner);
  const companies = expectStatus(await admin.get("/admin/billing/companies?limit=5"), 200);
  const response = await fetch(`${API_URL}/admin/console`);
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type") ?? "", /^text\/html/);
  const html = await response.text();
  assert.match(html, /<meta name="api-base" content="\/mretail\/api">/);
  assert.equal(response.headers.get("content-security-policy"), csp);
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(response.headers.get("x-frame-options"), "DENY");
  assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)[^>]*>[\s\S]*?<\/script>/i);
  assert.doesNotMatch(html, /\sstyle=/i);
  for (const company of companies.items as Array<{ id: string; legalName: string; owner: { email: string } | null }>) {
    assert.equal(html.includes(company.id), false);
    assert.equal(html.includes(company.legalName), false);
    if (company.owner?.email) assert.equal(html.includes(company.owner.email), false);
  }
});

test("admin console script and stylesheet are served, and other paths are not", async () => {
  const script = await fetch(`${API_URL}/admin/console/console.js`);
  assert.equal(script.status, 200);
  assert.match(script.headers.get("content-type") ?? "", /^application\/javascript/);
  const js = await script.text();
  assert.equal(js.includes("innerHTML"), false);
  const style = await fetch(`${API_URL}/admin/console/console.css`);
  assert.equal(style.status, 200);
  assert.match(style.headers.get("content-type") ?? "", /^text\/css/);
  const other = await fetch(`${API_URL}/admin/console/other.js`);
  assert.equal(other.status, 404);
  const dotted = await rawGet("/mretail/api/admin/console/../../health");
  assert.equal(dotted, 404);
});

test("admin writes require JSON, and cancel accepts an empty object", async () => {
  const admin = adminUser();
  const before = expectStatus(await admin.get("/admin/billing/settings"), 200);
  const plain = await fetch(`${API_URL}/admin/billing/settings`, {
    method: "PATCH",
    headers: { cookie: `${ACCESS_COOKIE}=t-${ADMIN_USER_ID}`, "content-type": "text/plain" },
    body: JSON.stringify({ gracePeriodDays: 4 }),
  });
  assert.equal(plain.status, 415);
  const saved = expectStatus(await admin.patch("/admin/billing/settings", { gracePeriodDays: before.gracePeriodDays === 4 ? 5 : 4 }), 200);
  assert.equal(saved.gracePeriodDays, before.gracePeriodDays === 4 ? 5 : 4);
  expectStatus(await admin.patch("/admin/billing/settings", { gracePeriodDays: before.gracePeriodDays }), 200);

  const owner = newUser();
  const shop = await createShop(owner, "27", {}, false);
  const cancelled = expectStatus(await admin.post(`/admin/billing/companies/${shop.id}/cancel`, {}), 200);
  assert.equal(typeof cancelled.cancelled, "number");
});

test("a signed-in non-admin still gets the console shell", async () => {
  const user = newUser();
  expectStatus(await user.get("/me"), 200);
  const shell = await fetch(`${API_URL}/admin/console`, { headers: { cookie: `${ACCESS_COOKIE}=t-${user.userId}` } });
  assert.equal(shell.status, 200);
});

test("swagger does not list the console routes", async () => {
  const response = await fetch(`${API_URL}/docs-json`);
  assert.equal(response.status, 200);
  const document = (await response.json()) as { paths: Record<string, unknown> };
  assert.equal(Object.keys(document.paths).some((path) => path.includes("/admin/console")), false);
});

function rawGet(path: string): Promise<number> {
  const url = new URL(API_URL);
  return new Promise((resolve, reject) => {
    const req = request({ hostname: url.hostname, port: url.port, path, method: "GET" }, (response) => {
      response.resume();
      response.on("end", () => resolve(response.statusCode ?? 0));
    });
    req.on("error", reject);
    req.end();
  });
}
