// Creates a demo shop for manual testing through the running API, as the logged-in user.
// Usage (PowerShell): $env:SEED_COOKIE="<access cookie value from the Auth UI>"; npm run db:seed
// Optional: SEED_API_URL (default http://localhost:<PORT>/<BASE_PATH>/api from .env).

import { randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { gstinCheckChar } from "../src/common/gst.ts";

const env = loadEnv();
const cookieName = env.AUTH_ACCESS_COOKIE;
const token = process.env.SEED_COOKIE?.trim();
const api = (process.env.SEED_API_URL ?? `http://localhost:${env.PORT ?? "4000"}/${env.BASE_PATH ?? "mretail"}/api`).replace(/\/+$/, "");
const today = localDay(new Date());

if (!cookieName) fail("AUTH_ACCESS_COOKIE is missing from .env");
if (!token) fail("set SEED_COOKIE to the value of the " + cookieName + " cookie after logging in through the Auth UI");

void main().catch((error: unknown) => fail(error instanceof Error ? error.message : String(error)));

async function main(): Promise<void> {
  const me = await call("GET", "/me");
  console.log(`seeding as ${me.email || me.id} against ${api}`);

  const suffix = randomBytes(2).toString("hex").toUpperCase();
  const shop = await call("POST", "/companies", {
    legalName: `Demo Medical Store ${suffix}`,
    address: "12 Station Road, Pune",
    stateCode: "27",
    stateName: "Maharashtra",
    gstin: demoGstin(),
    phone: "9800000000",
  });
  const path = `/companies/${shop.id}`;
  const units: Array<{ id: string; name: string }> = await call("GET", `${path}/units`);
  const piece = units.find((unit) => unit.name === "piece")!.id;
  const kg = units.find((unit) => unit.name === "kg")!.id;
  const strip = await call("POST", `${path}/units`, { name: "strip of 10", code: "STRIP10", baseUnitId: piece, factor: 10 });
  const cash = (await call("GET", `${path}/customers?isCash=true`)).items[0];

  const product = (fields: Record<string, unknown>) => call("POST", `${path}/products`, { unitId: piece, hsn: "3004", gstPercent: 12, ...fields });
  const paracetamol = await product({ type: "physical", name: "Paracetamol 500mg", sku: "PARA-500", trackBatch: true, trackExpiry: true });
  const syrup = await product({ type: "physical", name: "Cough Syrup 100ml", sku: "SYRUP-100", trackBatch: true, trackExpiry: true });
  const sanitizer = await product({ type: "physical", name: "Hand Sanitizer 500ml", sku: "SANI-500", hsn: "3808", gstPercent: 18 });
  const rice = await product({ type: "physical", name: "Basmati Rice", sku: "RICE-KG", unitId: kg, hsn: "1006", gstPercent: 5 });
  const consult = await product({ type: "service", name: "Health Checkup", sku: "SVC-CHECK", hsn: "9993", gstPercent: 18 });

  const localSupplier = await call("POST", `${path}/suppliers`, { name: "Pune Pharma Agency", stateCode: "27", stateName: "Maharashtra", gstin: "27AAACP1111A1ZD" });
  const outsideSupplier = await call("POST", `${path}/suppliers`, { name: "Karnataka Hygiene Distributors", stateCode: "29", stateName: "Karnataka", gstin: "29AAACK2222B1Z6" });
  const ravi = await call("POST", `${path}/customers`, { name: "Ravi Traders", phone: "9822222222", stateCode: "27", stateName: "Maharashtra", gstin: "27AAAPR3333C1Z4" });
  const anita = await call("POST", `${path}/customers`, { name: "Anita Desai", phone: "9833333333", stateCode: "27", stateName: "Maharashtra" });
  const clinic = await call("POST", `${path}/customers`, { name: "Bengaluru Clinic", stateCode: "29", stateName: "Karnataka", gstin: "29AABCB4444D1ZY" });

  await post(path, "opening-stocks", {
    docDate: today,
    note: "stock on go-live day",
    lines: [
      { productId: paracetamol.id, unitId: strip.id, qty: 20, unitCost: 15, batchNo: "PCM-A", expiryDate: "2028-06-30" },
      { productId: paracetamol.id, unitId: piece, qty: 20, unitCost: 1.2, batchNo: "PCM-OLD", expiryDate: "2026-10-31" },
      { productId: syrup.id, unitId: piece, qty: 30, unitCost: 55, batchNo: "SYR-1", expiryDate: "2027-03-31" },
      { productId: sanitizer.id, unitId: piece, qty: 50, unitCost: 40 },
      { productId: rice.id, unitId: kg, qty: 100, unitCost: 45 },
    ],
  });

  const bill = await post(path, "purchase-bills", {
    supplierId: outsideSupplier.id,
    docDate: today,
    note: "supplier bill KHD/1182",
    lines: [{ productId: sanitizer.id, unitId: piece, qty: 20, rate: 45 }],
    payments: [{ mode: "bank", amount: 500 }],
  });
  await post(path, "purchase-bills", {
    supplierId: localSupplier.id,
    docDate: today,
    taxMode: "inclusive",
    lines: [{ productId: syrup.id, unitId: piece, qty: 12, rate: 70, batchNo: "SYR-2", expiryDate: "2027-09-30" }],
  });

  const lotOf = async (productId: string, batchNo: string) => {
    const lots = await call("GET", `${path}/stock/lots?productId=${productId}&sellableOn=${today}`);
    return lots.items.find((lot: { batchNo: string | null }) => lot.batchNo === batchNo).id as string;
  };
  const pcmA = await lotOf(paracetamol.id, "PCM-A");

  const counter = await post(path, "sale-invoices", {
    customerId: cash.id,
    docDate: today,
    lines: [
      { productId: paracetamol.id, unitId: strip.id, qty: 2, rate: 30, lotId: pcmA },
      { productId: sanitizer.id, unitId: piece, qty: 1, rate: 120 },
      { productId: consult.id, unitId: piece, qty: 1, rate: 200 },
    ],
    receipts: [{ mode: "cash", amount: 380 }],
  });
  const credit = await post(path, "sale-invoices", {
    customerId: ravi.id,
    docDate: today,
    saleType: "wholesale",
    lines: [{ productId: rice.id, unitId: kg, qty: 20, rate: 60 }],
    receipts: [{ mode: "upi", amount: 500 }],
  });
  await post(path, "sale-invoices", {
    customerId: clinic.id,
    docDate: today,
    saleType: "wholesale",
    lines: [{ productId: syrup.id, unitId: piece, qty: 5, rate: 80, lotId: await lotOf(syrup.id, "SYR-1") }],
  });
  const draft = await call("POST", `${path}/sale-invoices`, {
    customerId: anita.id,
    docDate: today,
    lines: [{ productId: sanitizer.id, unitId: piece, qty: 2, rate: 120 }],
  });

  console.log(`
Shop "${shop.legalName}" is ready.

  companyId            ${shop.id}
  units                piece ${piece}, kg ${kg}, strip of 10 ${strip.id}
  products             Paracetamol (batch) ${paracetamol.id}
                       Cough Syrup (batch) ${syrup.id}
                       Hand Sanitizer      ${sanitizer.id}
                       Basmati Rice (kg)   ${rice.id}
                       Health Checkup (service) ${consult.id}
  customers            Cash ${cash.id}
                       Ravi Traders (owes money) ${ravi.id}
                       Anita Desai ${anita.id}
                       Bengaluru Clinic (inter-state) ${clinic.id}
  suppliers            Pune Pharma Agency ${localSupplier.id}
                       Karnataka Hygiene Distributors (inter-state, part paid) ${outsideSupplier.id}
  posted documents     counter sale ${counter.docNo} ${counter.id}
                       credit sale ${credit.docNo} ${credit.id}
                       purchase bill ${bill.docNo} ${bill.id}
  draft to play with   sale invoice for Anita ${draft.id}

Paracetamol batch PCM-OLD expired on 2026-10-31: selling it should be rejected.
`);
}

async function post(path: string, resource: string, body: unknown) {
  const draft = await call("POST", `${path}/${resource}`, body);
  return call("POST", `${path}/${resource}/${draft.id}/post`);
}

async function call(method: string, route: string, body?: unknown): Promise<any> {
  const response = await fetch(`${api}${route}`, {
    method,
    headers: { cookie: `${cookieName}=${token}`, ...(body === undefined ? {} : { "content-type": "application/json" }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  if (!response.ok) {
    const hint = response.status === 401 ? " (the cookie is missing, wrong or expired; copy it again from the browser)" : "";
    throw new Error(`${method} ${route} failed with ${response.status}${hint}: ${text}`);
  }
  return text ? JSON.parse(text) : null;
}

function loadEnv(): Record<string, string> {
  const values: Record<string, string> = {};
  const path = join(process.cwd(), ".env");
  if (existsSync(path)) {
    for (const line of readFileSync(path, "utf8").split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const eq = trimmed.indexOf("=");
      if (eq > 0) values[trimmed.slice(0, eq).trim()] = trimmed.slice(eq + 1).trim();
    }
  }
  for (const key of ["AUTH_ACCESS_COOKIE", "PORT", "BASE_PATH"]) {
    if (process.env[key]) values[key] = process.env[key]!;
  }
  return values;
}

function demoGstin(): string {
  const first14 = `27DEMO${randomBytes(4).toString("hex").toUpperCase()}`;
  return first14 + gstinCheckChar(first14);
}

function localDay(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}
