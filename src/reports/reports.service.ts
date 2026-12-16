import { BadRequestException, Injectable } from "@nestjs/common";
import { customerCreditSql, supplierCreditSql } from "../balances/balance.service";
import { isUuid, MembershipService } from "../company/membership.service";
import { addDays, dateParam, shopToday, withinDays } from "../common/dates";
import { likePattern } from "../common/query";
import { Database } from "../db/database";
import { excelReport } from "./report-excel";
import {
  layouts,
  paymentModeLabels,
  type PaymentBreakdown,
  type PaymentMode,
  type ReportCompany,
  type ReportDocument,
  type ReportName,
} from "./report-layout";
import { pdfReport } from "./report-pdf";

export const EXPORT_ROW_LIMIT = 10_000;

type Filters = Record<string, string | number | boolean | null>;

// rows: a SELECT whose columns are already named as the API row fields. summary: aggregate expressions over
// those rows, named as the API summary fields. Both use $1 for the company and the given values after it.
// extra: summary fields that do not come from the rows.
type Built = {
  filters: Filters;
  lines: string[];
  values: unknown[];
  rows: string;
  summary: string;
  extra?: Record<string, number | null>;
  order: string;
  numeric: string[];
};

const moneyText = new Intl.NumberFormat("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export type ExportFile = { buffer: Buffer; fileName: string; contentType: string };

const IST_OFFSET_MS = 330 * 60 * 1000;

const contentTypes = {
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  pdf: "application/pdf",
};

const documentNumbers = ["discountAmount", "taxableTotal", "cgstTotal", "sgstTotal", "igstTotal", "totalTax", "roundOff", "grandTotal", "paidAmount", "dueAmount"];

const documentSummary = (count: string) => `
  count(*) AS "${count}",
  COALESCE(SUM("discountAmount"), 0) AS "discountTotal",
  COALESCE(SUM("taxableTotal"), 0) AS "taxableTotal",
  COALESCE(SUM("cgstTotal"), 0) AS "cgstTotal",
  COALESCE(SUM("sgstTotal"), 0) AS "sgstTotal",
  COALESCE(SUM("igstTotal"), 0) AS "igstTotal",
  COALESCE(SUM("totalTax"), 0) AS "totalTax",
  COALESCE(SUM("roundOff"), 0) AS "roundOffTotal",
  COALESCE(SUM("grandTotal"), 0) AS "grandTotal",
  COALESCE(SUM("paidAmount"), 0) AS "paidTotal",
  COALESCE(SUM("dueAmount"), 0) AS "dueTotal"`;

const documentColumns = (alias: string) => `
  ${alias}.id, ${alias}.doc_date::text AS "docDate", ${alias}.doc_no AS "docNo", ${alias}.tax_mode AS "taxMode", ${alias}.supply_type AS "supplyType",
  ${alias}.discount_amount AS "discountAmount", ${alias}.taxable_total AS "taxableTotal", ${alias}.cgst_total AS "cgstTotal",
  ${alias}.sgst_total AS "sgstTotal", ${alias}.igst_total AS "igstTotal",
  ${alias}.cgst_total + ${alias}.sgst_total + ${alias}.igst_total AS "totalTax",
  ${alias}.round_off AS "roundOff", ${alias}.grand_total AS "grandTotal"`;

@Injectable()
export class ReportsService {
  constructor(
    private readonly database: Database,
    private readonly membership: MembershipService,
  ) {}

  async report(userId: string, companyId: string, report: ReportName, query: unknown) {
    await this.membership.requireMember(userId, companyId);
    const input = record(query);
    const limit = pageSize(input.limit);
    const offset = pageOffset(input.offset);
    const built = await this.build(report, companyId, input);
    const [company, summary, rows, paymentBreakdown] = await Promise.all([
      this.company(companyId),
      this.summary(companyId, built),
      this.database.pool.query(
        `SELECT * FROM (${built.rows}) r ORDER BY ${built.order} LIMIT $${built.values.length + 2} OFFSET $${built.values.length + 3}`,
        [companyId, ...built.values, limit, offset],
      ),
      report === "sales" ? this.paymentBreakdown(companyId, built) : null,
    ]);
    return {
      meta: { report, generatedAt: new Date().toISOString(), company, filters: built.filters },
      summary,
      ...(paymentBreakdown ? { paymentBreakdown } : {}),
      items: rows.rows.map((row) => toRow(row, built.numeric)),
      total: summary[layouts[report].countKey],
      limit,
      offset,
    };
  }

  async export(userId: string, companyId: string, report: ReportName, query: unknown): Promise<ExportFile> {
    await this.membership.requireMember(userId, companyId);
    const input = record(query);
    const format = formatOf(input.format);
    const built = await this.build(report, companyId, input);
    const [company, summary] = await Promise.all([this.company(companyId), this.summary(companyId, built)]);
    const layout = layouts[report];
    const count = summary[layout.countKey] ?? 0;
    if (count > EXPORT_ROW_LIMIT) throw new BadRequestException("Export is limited to 10,000 rows; narrow the filters and try again");
    const [rows, paymentBreakdown, logo] = await Promise.all([
      this.database.pool.query(`SELECT * FROM (${built.rows}) r ORDER BY ${built.order}`, [companyId, ...built.values]),
      report === "sales" ? this.paymentBreakdown(companyId, built) : null,
      format === "pdf" ? this.logo(companyId) : null,
    ]);
    const document: ReportDocument = {
      title: layout.title,
      fileName: fileName(report, built.filters),
      company,
      logo,
      paymentBreakdown,
      lines: built.lines,
      generatedAt: `${new Date(Date.now() + IST_OFFSET_MS).toISOString().slice(0, 16).replace("T", " ")} IST`,
      columns: layout.columns,
      rows: rows.rows.map((row) => toRow(row, built.numeric)),
      summary,
      totalLabel: `Total (${count} ${layout.noun})`,
      kpis: layout.kpis,
    };
    const buffer = format === "xlsx" ? await excelReport(document) : await pdfReport(document);
    return { buffer, fileName: `${document.fileName}.${format}`, contentType: contentTypes[format] };
  }

  private build(report: ReportName, companyId: string, input: Record<string, unknown>): Promise<Built> | Built {
    if (report === "sales") return this.sales(companyId, input);
    if (report === "purchases") return this.purchases(companyId, input);
    if (report === "stock") return stock(input);
    return expiry(input);
  }

  private async summary(companyId: string, built: Built): Promise<Record<string, number | null>> {
    const result = await this.database.pool.query(`SELECT ${built.summary} FROM (${built.rows}) r`, [companyId, ...built.values]);
    return { ...Object.fromEntries(Object.entries(result.rows[0]).map(([key, value]) => [key, Number(value)])), ...built.extra };
  }

  // The party's unapplied credit across all dates, as on its balance, so it is not limited by the report's filters.
  private async unappliedCredit(party: { id: string } | null, table: "customers" | "suppliers"): Promise<number | null> {
    if (!party) return null;
    const [creditSql, alias] = table === "customers" ? [customerCreditSql, "c"] : [supplierCreditSql, "s"];
    const result = await this.database.pool.query<{ credit: string }>(`SELECT (${creditSql}) AS credit FROM ${table} ${alias} WHERE ${alias}.id = $1`, [party.id]);
    return Number(result.rows[0].credit);
  }

  // Settlement of the report's invoices, split by how it was paid; receipts count whatever their own date.
  // The modes plus applied credit add up to summary.paidTotal.
  private async paymentBreakdown(companyId: string, built: Built): Promise<PaymentBreakdown> {
    const values = [companyId, ...built.values];
    const [receipts, credit] = await Promise.all([
      this.database.pool.query<{ mode: PaymentMode; receipt_count: string; amount: string }>(
        `SELECT r.mode, count(*) AS receipt_count, SUM(r.amount) AS amount
         FROM receipts r JOIN (${built.rows}) s ON s.id = r.sale_invoice_id
         WHERE r.status = 'posted'
         GROUP BY r.mode`,
        values,
      ),
      this.database.pool.query<{ credit_count: string; amount: string }>(
        `SELECT count(*) AS credit_count, COALESCE(SUM(a.amount), 0) AS amount
         FROM sale_credit_applications a JOIN (${built.rows}) s ON s.id = a.sale_invoice_id`,
        values,
      ),
    ]);
    const byMode = (Object.keys(paymentModeLabels) as PaymentMode[]).map((mode) => {
      const row = receipts.rows.find((item) => item.mode === mode);
      return { mode, receiptCount: Number(row?.receipt_count ?? 0), amount: Number(row?.amount ?? 0) };
    });
    const receiptsPaise = byMode.reduce((sum, row) => sum + Math.round(row.amount * 100), 0);
    const creditPaise = Math.round(Number(credit.rows[0].amount) * 100);
    return {
      byMode,
      receiptsTotal: receiptsPaise / 100,
      creditAppliedCount: Number(credit.rows[0].credit_count),
      creditAppliedAmount: creditPaise / 100,
      totalSettled: (receiptsPaise + creditPaise) / 100,
    };
  }

  private async logo(companyId: string): Promise<Buffer | null> {
    const result = await this.database.pool.query<{ data: Buffer }>("SELECT data FROM company_logos WHERE company_id = $1", [companyId]);
    return result.rows[0]?.data ?? null;
  }

  private async company(companyId: string): Promise<ReportCompany> {
    const result = await this.database.pool.query(
      `SELECT legal_name AS "legalName", gstin, address, state_code AS "stateCode", state_name AS "stateName", phone FROM company WHERE id = $1`,
      [companyId],
    );
    return result.rows[0] as ReportCompany;
  }

  private async sales(companyId: string, input: Record<string, unknown>): Promise<Built> {
    const { fromDate, toDate } = dateRange(input);
    const saleType = choiceOf(input.saleType, "saleType", ["retail", "wholesale"]);
    const supplyType = choiceOf(input.supplyType, "supplyType", ["intra", "inter"]);
    const paymentStatus = paymentStatusOf(input.paymentStatus);
    const customer = await this.party(companyId, input.customerId, "customerId", "customers", "customer");
    const staff = await this.party(companyId, input.staffId, "staffId", "staff", "staff member");
    const credit = await this.unappliedCredit(customer, "customers");
    const values: unknown[] = [fromDate, toDate];
    const where = ["i.company_id = $1", "i.status = 'posted'", "i.doc_date BETWEEN $2 AND $3"];
    const add = (column: string, value: unknown) => {
      values.push(value);
      where.push(`${column} = $${values.length + 1}`);
    };
    if (saleType) add("i.sale_type", saleType);
    if (supplyType) add("i.supply_type", supplyType);
    if (customer) add("i.customer_id", customer.id);
    if (staff) add("i.staff_id", staff.id);
    const rows = `
      SELECT ${documentColumns("i")},
        i.customer_id AS "customerId", COALESCE(i.customer_name, c.name) AS "customerName", i.customer_gstin AS "customerGstin",
        COALESCE(i.staff_name, s.name) AS "staffName", i.sale_type AS "saleType",
        COALESCE((SELECT SUM(amount) FROM receipts r WHERE r.sale_invoice_id = i.id AND r.status = 'posted'), 0)
          + COALESCE((SELECT SUM(amount) FROM sale_credit_applications a WHERE a.sale_invoice_id = i.id), 0) AS "paidAmount",
        COALESCE((SELECT SUM(grand_total) FROM credit_notes n WHERE n.sale_invoice_id = i.id AND n.status = 'posted'), 0) AS "creditNoteAmount"
      FROM sale_invoices i
      JOIN customers c ON c.id = i.customer_id
      LEFT JOIN staff s ON s.id = i.staff_id
      WHERE ${where.join(" AND ")}`;
    return {
      filters: {
        fromDate,
        toDate,
        saleType,
        supplyType,
        customerId: customer?.id ?? null,
        customerName: customer?.name ?? null,
        staffId: staff?.id ?? null,
        staffName: staff?.name ?? null,
        paymentStatus,
      },
      lines: [
        `Period: ${fromDate} to ${toDate}`,
        filterLine([
          ["Type", saleType],
          ["Supply", supplyType],
          ["Customer", customer?.name],
          ["Staff", staff?.name],
          ["Payment", paymentStatus === "all" ? null : paymentStatus],
        ]),
        ...creditLine(credit),
      ],
      values,
      rows: withDue(rows, "creditNoteAmount", paymentStatus),
      summary: `${documentSummary("invoiceCount")},
        count(*) FILTER (WHERE "saleType" = 'retail') AS "retailCount",
        count(*) FILTER (WHERE "saleType" = 'wholesale') AS "wholesaleCount",
        COALESCE(SUM("creditNoteAmount"), 0) AS "creditNoteTotal"`,
      extra: { unappliedCreditTotal: credit },
      order: `"docDate", "docNo", id`,
      numeric: [...documentNumbers, "creditNoteAmount"],
    };
  }

  private async purchases(companyId: string, input: Record<string, unknown>): Promise<Built> {
    const { fromDate, toDate } = dateRange(input);
    const supplyType = choiceOf(input.supplyType, "supplyType", ["intra", "inter"]);
    const paymentStatus = paymentStatusOf(input.paymentStatus);
    const supplier = await this.party(companyId, input.supplierId, "supplierId", "suppliers", "supplier");
    const credit = await this.unappliedCredit(supplier, "suppliers");
    const values: unknown[] = [fromDate, toDate];
    const where = ["b.company_id = $1", "b.status = 'posted'", "b.doc_date BETWEEN $2 AND $3"];
    if (supplyType) {
      values.push(supplyType);
      where.push(`b.supply_type = $${values.length + 1}`);
    }
    if (supplier) {
      values.push(supplier.id);
      where.push(`b.supplier_id = $${values.length + 1}`);
    }
    const rows = `
      SELECT ${documentColumns("b")},
        b.supplier_id AS "supplierId", COALESCE(b.supplier_name, s.name) AS "supplierName", b.supplier_gstin AS "supplierGstin",
        COALESCE((SELECT SUM(amount) FROM payments p WHERE p.purchase_bill_id = b.id AND p.status = 'posted'), 0)
          + COALESCE((SELECT SUM(amount) FROM purchase_credit_applications a WHERE a.purchase_bill_id = b.id), 0) AS "paidAmount",
        COALESCE((SELECT SUM(grand_total) FROM debit_notes d WHERE d.purchase_bill_id = b.id AND d.status = 'posted'), 0) AS "debitNoteAmount"
      FROM purchase_bills b
      JOIN suppliers s ON s.id = b.supplier_id
      WHERE ${where.join(" AND ")}`;
    return {
      filters: { fromDate, toDate, supplyType, supplierId: supplier?.id ?? null, supplierName: supplier?.name ?? null, paymentStatus },
      lines: [
        `Period: ${fromDate} to ${toDate}`,
        filterLine([
          ["Supply", supplyType],
          ["Supplier", supplier?.name],
          ["Payment", paymentStatus === "all" ? null : paymentStatus],
        ]),
        ...creditLine(credit),
      ],
      values,
      rows: withDue(rows, "debitNoteAmount", paymentStatus),
      summary: `${documentSummary("billCount")}, COALESCE(SUM("debitNoteAmount"), 0) AS "debitNoteTotal"`,
      extra: { unappliedCreditTotal: credit },
      order: `"docDate", "docNo", id`,
      numeric: [...documentNumbers, "debitNoteAmount"],
    };
  }

  private async party(companyId: string, raw: unknown, field: string, table: string, noun: string): Promise<{ id: string; name: string } | null> {
    if (raw === undefined || raw === "") return null;
    if (typeof raw !== "string" || !isUuid(raw)) throw new BadRequestException(`${field} must be an id`);
    const result = await this.database.pool.query<{ id: string; name: string }>(`SELECT id, name FROM ${table} WHERE id = $1 AND company_id = $2`, [raw, companyId]);
    if (!result.rows[0]) throw new BadRequestException(`${field} is not a ${noun} of this shop`);
    return result.rows[0];
  }
}

function stock(input: Record<string, unknown>): Built {
  const asOfDate = dateParam(input.asOfDate, "asOfDate") ?? shopToday();
  const stockStatus = choiceOf(input.stockStatus, "stockStatus", ["in_stock", "zero_stock", "all"]) ?? "in_stock";
  const isActive = choiceOf(input.isActive, "isActive", ["true", "false", "all"]) ?? "true";
  const search = typeof input.search === "string" && input.search.trim() !== "" ? input.search.trim() : null;
  const gstPercent = gstOf(input.gstPercent);
  const values: unknown[] = [asOfDate];
  const where = ["p.company_id = $1", "p.type = 'physical'"];
  if (search) {
    values.push(likePattern(search));
    const param = `$${values.length + 1}`;
    where.push(`(p.name ILIKE ${param} ESCAPE '\\' OR p.sku ILIKE ${param} ESCAPE '\\' OR p.hsn ILIKE ${param} ESCAPE '\\')`);
  }
  if (gstPercent !== null) {
    values.push(gstPercent);
    where.push(`p.gst_percent = $${values.length + 1}`);
  }
  if (isActive !== "all") {
    values.push(isActive === "true");
    where.push(`p.is_active = $${values.length + 1}`);
  }
  const sellable = "l.expiry_date IS NULL OR l.expiry_date >= $2::date";
  const grouped = `
    SELECT p.id AS "productId", p.sku, p.name AS "productName", p.hsn, p.gst_percent AS "gstPercent",
      u.code AS "unitCode", u.name AS "unitName", p.is_active AS "isActive",
      count(l.id) FILTER (WHERE l.qty_on_hand > 0) AS "activeLotCount",
      COALESCE(SUM(l.qty_on_hand), 0) AS "qtyOnHand",
      COALESCE(SUM(l.qty_on_hand) FILTER (WHERE ${sellable}), 0) AS "sellableQty",
      COALESCE(SUM(l.qty_on_hand) FILTER (WHERE l.expiry_date < $2::date), 0) AS "expiredQty",
      round(COALESCE(SUM(l.qty_on_hand * l.unit_cost), 0), 2) AS "stockValueAtCost",
      round(COALESCE(SUM(l.qty_on_hand * l.unit_cost) FILTER (WHERE ${sellable}), 0), 2) AS "sellableValueAtCost",
      round(COALESCE(SUM(l.qty_on_hand * l.unit_cost) FILTER (WHERE l.expiry_date < $2::date), 0), 2) AS "expiredValueAtCost",
      (
        SELECT sl2.mrp FROM stock_lots sl2
        WHERE sl2.company_id = p.company_id AND sl2.product_id = p.id AND sl2.qty_on_hand > 0
          AND (sl2.expiry_date IS NULL OR sl2.expiry_date >= $2::date)
        ORDER BY sl2.expiry_date ASC NULLS LAST, sl2.created_at ASC, sl2.id ASC
        LIMIT 1
      ) AS "nextLotMrp"
    FROM products p
    JOIN units u ON u.id = p.unit_id
    LEFT JOIN stock_lots l ON l.product_id = p.id AND l.company_id = p.company_id
    WHERE ${where.join(" AND ")}
    GROUP BY p.id, u.code, u.name`;
  const status = stockStatus === "in_stock" ? `WHERE x."qtyOnHand" > 0` : stockStatus === "zero_stock" ? `WHERE x."qtyOnHand" = 0` : "";
  return {
    filters: { asOfDate, search, stockStatus, gstPercent, isActive },
    lines: [
      `As of ${asOfDate}`,
      filterLine([
        ["Stock", stockStatus.replace("_", " ")],
        ["Search", search],
        ["GST", gstPercent === null ? null : `${gstPercent}%`],
        ["Products", isActive === "all" ? "active and inactive" : isActive === "true" ? "active" : "inactive"],
      ]),
    ],
    values,
    rows: `
      SELECT x.*, CASE WHEN x."qtyOnHand" = 0 THEN 0 ELSE round(x."stockValueAtCost" / x."qtyOnHand", 2) END AS "avgUnitCost"
      FROM (${grouped}) x ${status}`,
    summary: `
      count(*) AS "productCount",
      count(*) FILTER (WHERE "qtyOnHand" > 0) AS "inStockProductCount",
      count(*) FILTER (WHERE "qtyOnHand" = 0) AS "zeroStockProductCount",
      COALESCE(SUM("qtyOnHand"), 0) AS "totalQtyOnHand",
      COALESCE(SUM("sellableQty"), 0) AS "totalSellableQty",
      COALESCE(SUM("expiredQty"), 0) AS "totalExpiredQty",
      COALESCE(SUM("stockValueAtCost"), 0) AS "totalStockValueAtCost",
      COALESCE(SUM("sellableValueAtCost"), 0) AS "totalSellableValueAtCost",
      COALESCE(SUM("expiredValueAtCost"), 0) AS "totalExpiredValueAtCost"`,
    order: `"productName", sku, "productId"`,
    numeric: [
      "gstPercent",
      "activeLotCount",
      "qtyOnHand",
      "sellableQty",
      "expiredQty",
      "avgUnitCost",
      "stockValueAtCost",
      "sellableValueAtCost",
      "expiredValueAtCost",
      "nextLotMrp",
    ],
  };
}

function expiry(input: Record<string, unknown>): Built {
  const asOfDate = dateParam(input.asOfDate, "asOfDate") ?? shopToday();
  const days = withinDays(input.withinDays, "withinDays");
  const status = choiceOf(input.status, "status", ["expired", "expiring_soon", "at_risk", "valid", "all"]) ?? "at_risk";
  const search = typeof input.search === "string" && input.search.trim() !== "" ? input.search.trim() : null;
  const values: unknown[] = [asOfDate, addDays(asOfDate, days)];
  const where = ["l.company_id = $1", "l.qty_on_hand > 0", "l.expiry_date IS NOT NULL"];
  if (search) {
    values.push(likePattern(search));
    const param = `$${values.length + 1}`;
    where.push(`(p.name ILIKE ${param} ESCAPE '\\' OR p.sku ILIKE ${param} ESCAPE '\\' OR l.batch_no ILIKE ${param} ESCAPE '\\')`);
  }
  const lots = `
    SELECT l.id AS "lotId", l.product_id AS "productId", p.sku, p.name AS "productName", l.batch_no AS "batchNo",
      l.expiry_date::text AS "expiryDate", (l.expiry_date - $2::date) AS "daysToExpiry",
      CASE WHEN l.expiry_date < $2::date THEN 'expired' WHEN l.expiry_date <= $3::date THEN 'expiring_soon' ELSE 'valid' END AS "expiryStatus",
      l.qty_on_hand AS "qtyOnHand", u.code AS "unitCode", u.name AS "unitName", l.unit_cost AS "unitCost", l.mrp,
      round(l.qty_on_hand * l.unit_cost, 2) AS "valueAtCost",
      CASE WHEN l.purchase_line_id IS NOT NULL THEN 'purchase_bill' ELSE 'opening_stock' END AS "sourceType",
      COALESCE(pb.id, os.id) AS "sourceId",
      COALESCE(pb.doc_no, os.doc_no) AS "sourceDocNo",
      COALESCE(pb.doc_date, os.doc_date)::text AS "sourceDocDate"
    FROM stock_lots l
    JOIN products p ON p.id = l.product_id
    JOIN units u ON u.id = p.unit_id
    LEFT JOIN purchase_lines pl ON pl.id = l.purchase_line_id
    LEFT JOIN purchase_bills pb ON pb.id = pl.purchase_bill_id
    LEFT JOIN opening_stock_lines ol ON ol.id = l.opening_stock_line_id
    LEFT JOIN opening_stocks os ON os.id = ol.opening_stock_id
    WHERE ${where.join(" AND ")}`;
  const statusWhere =
    status === "all" ? "" : status === "at_risk" ? `WHERE x."expiryStatus" IN ('expired', 'expiring_soon')` : `WHERE x."expiryStatus" = '${status}'`;
  return {
    filters: { asOfDate, withinDays: days, status, search },
    lines: [
      `As of ${asOfDate}; expiring soon means within ${days} days (by ${addDays(asOfDate, days)})`,
      filterLine([
        ["Status", status === "at_risk" ? "expired and expiring soon" : status.replace("_", " ")],
        ["Search", search],
      ]),
    ],
    values,
    rows: `SELECT * FROM (${lots}) x ${statusWhere}`,
    summary: `
      count(*) AS "lotCount",
      count(*) FILTER (WHERE "expiryStatus" = 'expired') AS "expiredLotCount",
      count(*) FILTER (WHERE "expiryStatus" = 'expiring_soon') AS "expiringSoonLotCount",
      count(*) FILTER (WHERE "expiryStatus" = 'valid') AS "validLotCount",
      COALESCE(SUM("qtyOnHand"), 0) AS "totalQty",
      COALESCE(SUM("qtyOnHand") FILTER (WHERE "expiryStatus" = 'expired'), 0) AS "expiredQty",
      COALESCE(SUM("qtyOnHand") FILTER (WHERE "expiryStatus" = 'expiring_soon'), 0) AS "expiringSoonQty",
      COALESCE(SUM("valueAtCost"), 0) AS "totalValueAtCost",
      COALESCE(SUM("valueAtCost") FILTER (WHERE "expiryStatus" = 'expired'), 0) AS "expiredValueAtCost",
      COALESCE(SUM("valueAtCost") FILTER (WHERE "expiryStatus" = 'expiring_soon'), 0) AS "expiringSoonValueAtCost"`,
    order: `"expiryDate", "productName", "lotId"`,
    numeric: ["daysToExpiry", "qtyOnHand", "unitCost", "mrp", "valueAtCost"],
  };
}

function withDue(rows: string, returned: string, paymentStatus: string): string {
  const due = `SELECT x.*, GREATEST(0, x."grandTotal" - x."paidAmount" - x."${returned}") AS "dueAmount" FROM (${rows}) x`;
  if (paymentStatus === "all") return due;
  return `SELECT * FROM (${due}) y WHERE y."dueAmount" ${paymentStatus === "due" ? ">" : "<="} 0`;
}

function toRow(row: Record<string, unknown>, numeric: string[]): Record<string, unknown> {
  return Object.fromEntries(Object.entries(row).map(([key, value]) => [key, value !== null && numeric.includes(key) ? Number(value) : value]));
}

function dateRange(input: Record<string, unknown>): { fromDate: string; toDate: string } {
  const toDate = dateParam(input.toDate, "toDate") ?? shopToday();
  const fromDate = dateParam(input.fromDate, "fromDate") ?? `${toDate.slice(0, 8)}01`;
  if (fromDate > toDate) throw new BadRequestException("fromDate cannot be after toDate");
  return { fromDate, toDate };
}

function fileName(report: ReportName, filters: Filters): string {
  if (filters.fromDate) return `${report}-${filters.fromDate}-to-${filters.toDate}`;
  return `${report}-${filters.asOfDate}`;
}

function filterLine(pairs: Array<[string, string | null | undefined]>): string {
  const set = pairs.filter(([, value]) => value);
  return set.length ? `Filters: ${set.map(([label, value]) => `${label} ${value}`).join(" | ")}` : "Filters: none";
}

function creditLine(credit: number | null): string[] {
  return credit === null ? [] : [`Unapplied credit (all dates): ₹ ${moneyText.format(credit)}`];
}

function formatOf(value: unknown): "xlsx" | "pdf" {
  if (value !== "xlsx" && value !== "pdf") throw new BadRequestException("format must be xlsx or pdf");
  return value;
}

function paymentStatusOf(value: unknown): "all" | "paid" | "due" {
  return choiceOf(value, "paymentStatus", ["all", "paid", "due"]) ?? "all";
}

function choiceOf<T extends string>(value: unknown, field: string, allowed: readonly T[]): T | null {
  if (value === undefined || value === "") return null;
  if (typeof value !== "string" || !allowed.includes(value as T)) {
    const last = allowed[allowed.length - 1];
    const options = allowed.length === 2 ? `${allowed[0]} or ${last}` : `${allowed.slice(0, -1).join(", ")}, or ${last}`;
    throw new BadRequestException(`${field} must be ${options}`);
  }
  return value as T;
}

function gstOf(value: unknown): number | null {
  if (value === undefined || value === "") return null;
  const parsed = Number(value);
  if (![0, 5, 12, 18, 28].includes(parsed) || String(value).trim() === "") throw new BadRequestException("gstPercent must be 0, 5, 12, 18, or 28");
  return parsed;
}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return value as Record<string, unknown>;
}

function pageSize(value: unknown): number {
  if (value === undefined || value === "") return 50;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 100) throw new BadRequestException("limit must be an integer from 1 to 100");
  return parsed;
}

function pageOffset(value: unknown): number {
  if (value === undefined || value === "") return 0;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 0) throw new BadRequestException("offset must be an integer of 0 or more");
  return parsed;
}
