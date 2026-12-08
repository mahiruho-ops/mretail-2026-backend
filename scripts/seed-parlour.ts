// Creates a demo beauty parlour (services plus retail products) for manual testing, as the logged-in user.
// Usage (PowerShell): $env:SEED_COOKIE="<access cookie value from the Auth UI>"; npm run db:seed:parlour
// Optional: SEED_API_URL (default http://localhost:<PORT>/<BASE_PATH>/api from .env).

import { addDays, api, call, demoGstin, post, run, suffix, today } from "./seed-common.ts";

run(main);

async function main(): Promise<void> {
  const me = await call("GET", "/me");
  console.log(`seeding as ${me.email || me.id} against ${api}`);

  const shop = await call("POST", "/companies", {
    legalName: `Glow Beauty Parlour ${suffix()}`,
    address: "3 FC Road, Shivajinagar, Pune",
    stateCode: "27",
    stateName: "Maharashtra",
    gstin: demoGstin("27"),
    phone: "9811111111",
  });
  const path = `/companies/${shop.id}`;
  const units: Array<{ id: string; name: string }> = await call("GET", `${path}/units`);
  const piece = units.find((unit) => unit.name === "piece")!.id;
  const ltr = units.find((unit) => unit.name === "ltr")!.id;
  const pack = await call("POST", `${path}/units`, { name: "pack of 12", code: "PK12", baseUnitId: piece, factor: 12 });
  const cash = (await call("GET", `${path}/customers?isCash=true`)).items[0];

  const product = (fields: Record<string, unknown>) => call("POST", `${path}/products`, { type: "physical", unitId: piece, gstPercent: 18, ...fields });
  const shampoo = await product({ name: "Herbal Shampoo 200ml", sku: "BP-SHAMP-200", hsn: "3305", trackBatch: true, trackExpiry: true });
  const faceWash = await product({ name: "Neem Face Wash 100ml", sku: "BP-FW-100", hsn: "3304", trackExpiry: true });
  const hairColour = await product({ name: "Hair Colour Kit Burgundy", sku: "BP-HCK-BRG", hsn: "3305", trackBatch: true, trackExpiry: true });
  const nailPolish = await product({ name: "Nail Polish 9ml", sku: "BP-NAIL-9", hsn: "3304" });
  const hairOil = await product({ name: "Coconut Hair Oil (loose)", sku: "BP-OIL-LTR", hsn: "3305", unitId: ltr });
  const cotton = await product({ name: "Cotton Pads", sku: "BP-COTTON", hsn: "5601", gstPercent: 12 });
  const service = (fields: Record<string, unknown>) => product({ type: "service", hsn: "999722", ...fields });
  const haircut = await service({ name: "Haircut and Styling", sku: "SVC-HAIRCUT", hsn: "999721" });
  const facial = await service({ name: "Gold Facial", sku: "SVC-FACIAL" });
  const maniPedi = await service({ name: "Manicure and Pedicure", sku: "SVC-MANIPEDI" });
  const bridal = await service({ name: "Bridal Makeup", sku: "SVC-BRIDAL" });

  const priya = await call("POST", `${path}/staff`, { name: "Priya Kulkarni", phone: "9822000001" });
  const neha = await call("POST", `${path}/staff`, { name: "Neha Shaikh", phone: "9822000002" });
  const kavita = await call("POST", `${path}/staff`, { name: "Kavita More", phone: "9822000003", isActive: false });

  const localSupplier = await call("POST", `${path}/suppliers`, { name: "Pune Beauty Distributors", stateCode: "27", stateName: "Maharashtra", gstin: demoGstin("27") });
  const outsideSupplier = await call("POST", `${path}/suppliers`, { name: "Surat Cosmetics Pvt Ltd", stateCode: "24", stateName: "Gujarat", gstin: demoGstin("24") });
  const meera = await call("POST", `${path}/customers`, { name: "Meera Joshi", phone: "9833000001", stateCode: "27", stateName: "Maharashtra" });
  const planners = await call("POST", `${path}/customers`, { name: "Goa Wedding Planners", phone: "9833000002", stateCode: "30", stateName: "Goa", gstin: demoGstin("30") });

  const opening = await post(path, "opening-stocks", {
    docDate: today,
    note: "stock on go-live day",
    lines: [
      { productId: shampoo.id, unitId: piece, qty: 24, unitCost: 140, batchNo: "SH-A", expiryDate: addDays(today, 540) },
      { productId: shampoo.id, unitId: piece, qty: 3, unitCost: 130, batchNo: "SH-OLD", expiryDate: addDays(today, -15) },
      { productId: faceWash.id, unitId: piece, qty: 10, unitCost: 90, expiryDate: addDays(today, 20) },
      { productId: faceWash.id, unitId: piece, qty: 15, unitCost: 95, expiryDate: addDays(today, 400) },
      { productId: nailPolish.id, unitId: piece, qty: 40, unitCost: 60 },
      { productId: hairOil.id, unitId: ltr, qty: 10, unitCost: 180 },
      { productId: cotton.id, unitId: pack.id, qty: 10, unitCost: 48 },
    ],
  });

  const colourBill = await post(path, "purchase-bills", {
    supplierId: outsideSupplier.id,
    docDate: today,
    note: "supplier bill SCP/2291",
    lines: [{ productId: hairColour.id, unitId: piece, qty: 12, rate: 250, batchNo: "HC-24A", expiryDate: addDays(today, 365) }],
    payments: [{ mode: "bank", amount: 1500 }],
  });
  await post(path, "purchase-bills", {
    supplierId: localSupplier.id,
    docDate: today,
    taxMode: "inclusive",
    lines: [
      { productId: cotton.id, unitId: pack.id, qty: 5, rate: 60 },
      { productId: shampoo.id, unitId: piece, qty: 12, rate: 160, batchNo: "SH-B", expiryDate: addDays(today, 700) },
    ],
    payments: [{ mode: "upi", amount: 2220 }],
  });

  const lots = await call("GET", `${path}/stock/lots?productId=${shampoo.id}&sellableOn=${today}`);
  const shA = lots.items.find((lot: { batchNo: string | null }) => lot.batchNo === "SH-A").id as string;

  const counterDraft = await call("POST", `${path}/sale-invoices`, {
    customerId: cash.id,
    staffId: priya.id,
    docDate: today,
    lines: [
      { productId: haircut.id, unitId: piece, qty: 1, rate: 400 },
      { productId: facial.id, unitId: piece, qty: 1, rate: 1200 },
      { productId: shampoo.id, unitId: piece, qty: 1, rate: 299, lotId: shA },
      { productId: hairOil.id, unitId: ltr, qty: 0.5, rate: 360 },
    ],
  });
  await call("PATCH", `${path}/sale-invoices/${counterDraft.id}`, { receipts: [{ mode: "cash", amount: counterDraft.grandTotal }] });
  const counter = await call("POST", `${path}/sale-invoices/${counterDraft.id}/post`);

  const meeraSale = await post(path, "sale-invoices", {
    customerId: meera.id,
    staffId: neha.id,
    docDate: today,
    lines: [
      { productId: maniPedi.id, unitId: piece, qty: 1, rate: 900 },
      { productId: nailPolish.id, unitId: piece, qty: 2, rate: 199 },
      { productId: faceWash.id, unitId: piece, qty: 1, rate: 249 },
    ],
    receipts: [{ mode: "upi", amount: 500 }],
  });
  await post(path, "receipts", { saleInvoiceId: meeraSale.id, docDate: today, mode: "cash", amount: 300 });

  const bridalSale = await post(path, "sale-invoices", {
    customerId: planners.id,
    staffId: neha.id,
    docDate: today,
    saleType: "wholesale",
    note: "two bridal bookings, Dec weddings",
    lines: [{ productId: bridal.id, unitId: piece, qty: 2, rate: 8000 }],
    receipts: [{ mode: "bank", amount: 5000 }],
  });

  const draft = await call("POST", `${path}/sale-invoices`, {
    customerId: meera.id,
    staffId: priya.id,
    docDate: today,
    lines: [{ productId: haircut.id, unitId: piece, qty: 1, rate: 400 }],
  });

  console.log(`
Shop "${shop.legalName}" is ready.

  companyId            ${shop.id}
  units                piece ${piece}, ltr ${ltr}, pack of 12 ${pack.id}
  retail products      Herbal Shampoo (batch, expiry) ${shampoo.id}
                       Neem Face Wash (expiry)       ${faceWash.id}
                       Hair Colour Kit (batch, expiry) ${hairColour.id}
                       Nail Polish                   ${nailPolish.id}
                       Coconut Hair Oil (by ltr)     ${hairOil.id}
                       Cotton Pads (12% GST, bought by the pack) ${cotton.id}
  services (SAC, 18%)  Haircut and Styling ${haircut.id}
                       Gold Facial ${facial.id}
                       Manicure and Pedicure ${maniPedi.id}
                       Bridal Makeup ${bridal.id}
  staff                Priya Kulkarni ${priya.id}
                       Neha Shaikh ${neha.id}
                       Kavita More (inactive) ${kavita.id}
  customers            Cash ${cash.id}
                       Meera Joshi (owes money) ${meera.id}
                       Goa Wedding Planners (inter-state, owes money) ${planners.id}
  suppliers            Pune Beauty Distributors ${localSupplier.id}
                       Surat Cosmetics (inter-state, part paid) ${outsideSupplier.id}
  posted documents     opening stock ${opening.docNo}
                       counter sale by Priya ${counter.docNo} (${counter.grandTotal})
                       Meera's sale by Neha ${meeraSale.docNo}, plus a later cash receipt
                       bridal booking by Neha ${bridalSale.docNo}
                       hair colour bill ${colourBill.docNo}
  draft to play with   haircut for Meera ${draft.id}

Shampoo batch SH-OLD expired 15 days ago and one face wash lot expires in 20 days: both show in the dashboard expiry alerts.
`);
}
