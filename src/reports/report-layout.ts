export type ReportName = "sales" | "purchases" | "stock" | "expiry";

export type ReportCompany = {
  legalName: string;
  gstin: string;
  address: string;
  stateCode: string;
  stateName: string;
  phone: string;
};

export type CellKind = "text" | "money" | "qty" | "mrp" | "int";

// width is in Excel characters. pdf is a relative PDF width; a column without it is left out of the PDF,
// which has room for about 12 columns on landscape A4. total names the summary field shown in the totals row.
export type Column = { key: string; header: string; kind: CellKind; width: number; pdf?: number; total?: string };

export type Kpi = { label: string; key: string; kind: "money" | "qty" | "int" };

export type PaymentMode = "cash" | "upi" | "card" | "bank";

export type PaymentBreakdown = {
  byMode: Array<{ mode: PaymentMode; receiptCount: number; amount: number }>;
  receiptsTotal: number;
  creditAppliedCount: number;
  creditAppliedAmount: number;
  totalSettled: number;
};

export const paymentModeLabels: Record<PaymentMode, string> = { cash: "Cash", upi: "UPI", card: "Card", bank: "Bank" };
export const PAYMENT_BREAKDOWN_TITLE = "Payments against these invoices";

export type ReportDocument = {
  title: string;
  fileName: string;
  company: ReportCompany;
  logo: Buffer | null;
  paymentBreakdown: PaymentBreakdown | null;
  lines: string[];
  generatedAt: string;
  columns: Column[];
  rows: Array<Record<string, unknown>>;
  summary: Record<string, number | null>;
  totalLabel: string;
  kpis: Kpi[];
};

const enumLabels: Record<string, string> = {
  expiring_soon: "expiring soon",
  purchase_bill: "purchase bill",
  opening_stock: "opening stock",
};

export function displayText(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "boolean") return value ? "Yes" : "No";
  return enumLabels[String(value)] ?? String(value);
}

const text = (key: string, header: string, width: number, pdf?: number): Column => ({ key, header, kind: "text", width, pdf });
const money = (key: string, header: string, total?: string, pdf?: number): Column => ({ key, header, kind: "money", width: 14, pdf, total });
const qty = (key: string, header: string, total?: string, pdf?: number): Column => ({ key, header, kind: "qty", width: 13, pdf, total });

const documentTotals: Column[] = [
  money("discountAmount", "Discount", "discountTotal"),
  money("taxableTotal", "Taxable", "taxableTotal", 62),
  money("cgstTotal", "CGST", "cgstTotal", 50),
  money("sgstTotal", "SGST", "sgstTotal", 50),
  money("igstTotal", "IGST", "igstTotal", 50),
  money("totalTax", "Total GST", "totalTax"),
  money("roundOff", "Round Off", "roundOffTotal"),
  money("grandTotal", "Grand Total", "grandTotal", 66),
  money("paidAmount", "Paid", "paidTotal", 62),
];

export const layouts: Record<ReportName, { title: string; columns: Column[]; kpis: Kpi[]; countKey: string; noun: string }> = {
  sales: {
    title: "Sales Report",
    countKey: "invoiceCount",
    noun: "invoices",
    columns: [
      text("docDate", "Date", 12, 52),
      text("docNo", "Invoice No", 20, 80),
      text("customerName", "Customer", 28, 120),
      text("customerGstin", "Customer GSTIN", 18, 84),
      text("staffName", "Staff", 18),
      text("saleType", "Type", 10),
      text("taxMode", "Tax Mode", 11),
      text("supplyType", "Supply", 8),
      ...documentTotals,
      money("creditNoteAmount", "Credit Notes", "creditNoteTotal"),
      money("dueAmount", "Due", "dueTotal", 60),
    ],
    kpis: [
      { label: "Invoices", key: "invoiceCount", kind: "int" },
      { label: "Taxable", key: "taxableTotal", kind: "money" },
      { label: "Total GST", key: "totalTax", kind: "money" },
      { label: "Grand Total", key: "grandTotal", kind: "money" },
      { label: "Total Due", key: "dueTotal", kind: "money" },
    ],
  },
  purchases: {
    title: "Purchase Report",
    countKey: "billCount",
    noun: "bills",
    columns: [
      text("docDate", "Date", 12, 52),
      text("docNo", "Bill No", 20, 80),
      text("supplierName", "Supplier", 28, 120),
      text("supplierGstin", "Supplier GSTIN", 18, 84),
      text("taxMode", "Tax Mode", 11),
      text("supplyType", "Supply", 8),
      ...documentTotals,
      money("debitNoteAmount", "Debit Notes", "debitNoteTotal"),
      money("dueAmount", "Due", "dueTotal", 60),
    ],
    kpis: [
      { label: "Bills", key: "billCount", kind: "int" },
      { label: "Taxable", key: "taxableTotal", kind: "money" },
      { label: "Total GST", key: "totalTax", kind: "money" },
      { label: "Grand Total", key: "grandTotal", kind: "money" },
      { label: "Total Due", key: "dueTotal", kind: "money" },
    ],
  },
  stock: {
    title: "Stock Valuation",
    countKey: "productCount",
    noun: "products",
    columns: [
      text("sku", "SKU", 16, 66),
      text("productName", "Product", 32, 150),
      text("hsn", "HSN", 10, 44),
      { key: "gstPercent", header: "GST %", kind: "int", width: 7, pdf: 32 },
      text("unitCode", "Unit", 8, 34),
      { key: "activeLotCount", header: "Lots", kind: "int", width: 7, pdf: 30 },
      qty("qtyOnHand", "Qty on Hand", "totalQtyOnHand", 56),
      qty("sellableQty", "Sellable Qty", "totalSellableQty", 56),
      qty("expiredQty", "Expired Qty", "totalExpiredQty", 52),
      money("avgUnitCost", "Avg Unit Cost", undefined, 56),
      money("stockValueAtCost", "Stock Value", "totalStockValueAtCost", 70),
      money("sellableValueAtCost", "Sellable Value", "totalSellableValueAtCost"),
      money("expiredValueAtCost", "Expired Value", "totalExpiredValueAtCost", 64),
      { key: "nextLotMrp", header: "Next Lot MRP", kind: "mrp", width: 13, pdf: 56 },
      text("isActive", "Active", 8),
    ],
    kpis: [
      { label: "Products", key: "productCount", kind: "int" },
      { label: "In Stock", key: "inStockProductCount", kind: "int" },
      { label: "Stock Value", key: "totalStockValueAtCost", kind: "money" },
      { label: "Sellable Value", key: "totalSellableValueAtCost", kind: "money" },
      { label: "Expired Value", key: "totalExpiredValueAtCost", kind: "money" },
    ],
  },
  expiry: {
    title: "Expiry Report",
    countKey: "lotCount",
    noun: "lots",
    columns: [
      text("productName", "Product", 30, 140),
      text("sku", "SKU", 16, 66),
      text("batchNo", "Batch", 14, 66),
      text("expiryDate", "Expiry", 12, 54),
      { key: "daysToExpiry", header: "Days", kind: "int", width: 7, pdf: 34 },
      text("expiryStatus", "Status", 14, 62),
      qty("qtyOnHand", "Qty", "totalQty", 54),
      text("unitCode", "Unit", 8, 34),
      money("unitCost", "Unit Cost", undefined, 54),
      { key: "mrp", header: "MRP / Base Unit", kind: "mrp", width: 14, pdf: 56 },
      money("valueAtCost", "Value at Cost", "totalValueAtCost", 64),
      text("sourceDocNo", "Source Doc", 20, 84),
      text("sourceDocDate", "Source Date", 12),
    ],
    kpis: [
      { label: "Lots", key: "lotCount", kind: "int" },
      { label: "Expired Lots", key: "expiredLotCount", kind: "int" },
      { label: "Expiring Soon", key: "expiringSoonLotCount", kind: "int" },
      { label: "Expired Value", key: "expiredValueAtCost", kind: "money" },
      { label: "Expiring Value", key: "expiringSoonValueAtCost", kind: "money" },
    ],
  },
};
