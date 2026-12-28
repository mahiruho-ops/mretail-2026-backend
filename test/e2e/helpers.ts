import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { gstinCheckChar } from "../../src/common/gst.ts";

export const API_URL = need("API_URL");
export const LIMITED_API_URL = need("LIMITED_API_URL");
export const FAKE_AUTH_URL = need("FAKE_AUTH_URL");
export const ACCESS_COOKIE = need("AUTH_ACCESS_COOKIE");
export const ADMIN_USER_ID = need("ADMIN_USER_ID");
export const DAY = "2026-11-30";

export type Res = { status: number; body: any; headers: Headers };

export type Client = {
  userId: string;
  get(path: string): Promise<Res>;
  post(path: string, body?: unknown): Promise<Res>;
  patch(path: string, body: unknown): Promise<Res>;
  del(path: string): Promise<Res>;
};

export function newUser(base = API_URL, userId = randomUUID()): Client {
  return client(base, `${ACCESS_COOKIE}=t-${userId}`, userId);
}

export function client(base: string, cookie: string | null, userId = ""): Client {
  const send = async (method: string, path: string, body?: unknown): Promise<Res> => {
    const headers: Record<string, string> = {};
    if (cookie) headers.cookie = cookie;
    if (body !== undefined) headers["content-type"] = "application/json";
    const response = await fetch(`${base}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    let parsed: unknown = text;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      // not JSON
    }
    return { status: response.status, body: parsed, headers: response.headers };
  };
  return {
    userId,
    get: (path) => send("GET", path),
    post: (path, body) => send("POST", path, body ?? {}),
    patch: (path, body) => send("PATCH", path, body),
    del: (path) => send("DELETE", path),
  };
}

export function expectStatus(res: Res, status: number): any {
  assert.equal(res.status, status, `expected ${status}, got ${res.status}: ${JSON.stringify(res.body)}`);
  return res.body;
}

export function expectError(res: Res, status: number, message?: RegExp): void {
  expectStatus(res, status);
  if (message) {
    const text = JSON.stringify(res.body);
    assert.match(text, message, `error message ${text} does not match ${message}`);
  }
}

export function gstin(stateCode = "27"): string {
  const first14 = `${stateCode}${randomBytes(6).toString("hex").toUpperCase()}`;
  return first14 + gstinCheckChar(first14);
}

export type Shop = {
  id: string;
  piece: string;
  kg: string;
  cashCustomerId: string;
  path: string;
};

export function adminUser(): Client {
  return newUser(API_URL, ADMIN_USER_ID);
}

// Every shop is given a free subscription so tests can write to it; pass subscribe false to test billing itself.
export async function createShop(user: Client, stateCode = "27", extra: Record<string, unknown> = {}, subscribe = true): Promise<Shop> {
  const company = expectStatus(
    await user.post("/companies", {
      legalName: `Test Shop ${randomUUID().slice(0, 6)}`,
      address: "1 Market Road",
      stateCode,
      stateName: stateCode === "27" ? "Maharashtra" : "Other",
      gstin: gstin(stateCode),
      ...extra,
    }),
    201,
  );
  if (subscribe) {
    expectStatus(await adminUser().post(`/admin/billing/companies/${company.id}/activate`, { waivePayment: true, note: "e2e" }), 200);
  }
  const path = `/companies/${company.id}`;
  const units = expectStatus(await user.get(`${path}/units`), 200) as Array<{ id: string; name: string }>;
  const customers = expectStatus(await user.get(`${path}/customers?isCash=true`), 200);
  return {
    id: company.id,
    piece: units.find((unit) => unit.name === "piece")!.id,
    kg: units.find((unit) => unit.name === "kg")!.id,
    cashCustomerId: customers.items[0].id,
    path,
  };
}

export async function createProduct(user: Client, shop: Shop, fields: Record<string, unknown> = {}): Promise<any> {
  return expectStatus(
    await user.post(`${shop.path}/products`, {
      type: "physical",
      name: `Product ${randomUUID().slice(0, 6)}`,
      sku: `SKU-${randomUUID().slice(0, 8)}`,
      unitId: shop.piece,
      hsn: "3004",
      gstPercent: 12,
      ...fields,
    }),
    201,
  );
}

export async function createParty(user: Client, shop: Shop, kind: "customers" | "suppliers", fields: Record<string, unknown> = {}): Promise<any> {
  return expectStatus(
    await user.post(`${shop.path}/${kind}`, { name: `Party ${randomUUID().slice(0, 6)}`, stateCode: "27", stateName: "Maharashtra", ...fields }),
    201,
  );
}

export async function postedOpeningStock(user: Client, shop: Shop, lines: Array<Record<string, unknown>>, docDate = DAY): Promise<any> {
  const draft = expectStatus(await user.post(`${shop.path}/opening-stocks`, { docDate, lines }), 201);
  return expectStatus(await user.post(`${shop.path}/opening-stocks/${draft.id}/post`), 200);
}

export async function createAndPost(user: Client, shop: Shop, resource: string, body: Record<string, unknown>): Promise<any> {
  const draft = expectStatus(await user.post(`${shop.path}/${resource}`, body), 201);
  return expectStatus(await user.post(`${shop.path}/${resource}/${draft.id}/post`), 200);
}

export async function lotQty(user: Client, shop: Shop, lotId: string): Promise<number> {
  const lots = expectStatus(await user.get(`${shop.path}/stock/lots?limit=100`), 200);
  const lot = lots.items.find((item: { id: string }) => item.id === lotId);
  assert.ok(lot, `lot ${lotId} not found`);
  return lot.qtyOnHand;
}

function need(key: string): string {
  const value = process.env[key];
  if (!value) throw new Error(`${key} is not set; run the suite with npm run test:e2e`);
  return value;
}
