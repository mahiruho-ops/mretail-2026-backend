import { BadRequestException, Injectable } from "@nestjs/common";
import { billDueSql, customerCreditSql, saleDueSql } from "../balances/balance.service";
import { addDays, dateParam, shopToday, withinDays } from "../common/dates";
import { MembershipService } from "../company/membership.service";
import { Database } from "../db/database";

type Period = "today" | "7d" | "month";

const taxSql = (table: string, from: string, to: string) => `
  SELECT COALESCE(SUM(cgst_total), 0) AS cgst, COALESCE(SUM(sgst_total), 0) AS sgst, COALESCE(SUM(igst_total), 0) AS igst
  FROM ${table} WHERE company_id = $1 AND status = 'posted' AND doc_date BETWEEN ${from} AND ${to}`;

@Injectable()
export class DashboardService {
  constructor(
    private readonly database: Database,
    private readonly membership: MembershipService,
  ) {}

  async summary(userId: string, companyId: string, query: unknown) {
    await this.membership.requireMember(userId, companyId);
    const input = query && typeof query === "object" ? (query as Record<string, unknown>) : {};
    const asOfDate = dateParam(input.asOfDate, "asOfDate") ?? shopToday();
    const period = periodOf(input.period);
    const chartDays = chartDaysOf(input.chartDays);
    const soonDate = addDays(asOfDate, withinDays(input.expiringWithinDays));
    const fromDate = period === "today" ? asOfDate : period === "7d" ? addDays(asOfDate, -6) : `${asOfDate.slice(0, 8)}01`;
    const pool = this.database.pool;
    const range = [companyId, fromDate, asOfDate];

    const [sales, receipts, purchases, receivables, credit, payables, outSale, outNote, inBill, inNote, series, alerts, alertItems, drafts, recent] =
      await Promise.all([
        pool.query(
          `SELECT COALESCE(SUM(grand_total), 0) AS total,
             COALESCE(SUM(grand_total) FILTER (WHERE sale_type = 'retail'), 0) AS retail,
             COALESCE(SUM(grand_total) FILTER (WHERE sale_type = 'wholesale'), 0) AS wholesale,
             COUNT(*) AS count
           FROM sale_invoices WHERE company_id = $1 AND status = 'posted' AND doc_date BETWEEN $2 AND $3`,
          range,
        ),
        pool.query(`SELECT COALESCE(SUM(amount), 0) AS total FROM receipts WHERE company_id = $1 AND status = 'posted' AND doc_date BETWEEN $2 AND $3`, range),
        pool.query(
          `SELECT COALESCE(SUM(grand_total), 0) AS total, COUNT(*) AS count
           FROM purchase_bills WHERE company_id = $1 AND status = 'posted' AND doc_date BETWEEN $2 AND $3`,
          range,
        ),
        pool.query(
          `SELECT COALESCE(SUM(due), 0) AS total, COUNT(DISTINCT customer_id) FILTER (WHERE due > 0) AS parties
           FROM (SELECT i.customer_id, ${saleDueSql} AS due FROM sale_invoices i WHERE i.company_id = $1 AND i.status = 'posted') s`,
          [companyId],
        ),
        pool.query(`SELECT COALESCE(SUM(${customerCreditSql}), 0) AS total FROM customers c WHERE c.company_id = $1`, [companyId]),
        pool.query(
          `SELECT COALESCE(SUM(due), 0) AS total, COUNT(*) FILTER (WHERE due > 0) AS bills
           FROM (SELECT ${billDueSql} AS due FROM purchase_bills b WHERE b.company_id = $1 AND b.status = 'posted') s`,
          [companyId],
        ),
        pool.query(taxSql("sale_invoices", "$2", "$3"), range),
        pool.query(taxSql("credit_notes", "$2", "$3"), range),
        pool.query(taxSql("purchase_bills", "$2", "$3"), range),
        pool.query(taxSql("debit_notes", "$2", "$3"), range),
        pool.query(
          `SELECT d::date AS date,
             COALESCE((SELECT SUM(grand_total) FROM sale_invoices WHERE company_id = $1 AND status = 'posted' AND doc_date = d::date), 0) AS sales,
             COALESCE((SELECT SUM(grand_total) FROM sale_invoices WHERE company_id = $1 AND status = 'posted' AND doc_date = d::date AND sale_type = 'retail'), 0) AS retail,
             COALESCE((SELECT SUM(grand_total) FROM sale_invoices WHERE company_id = $1 AND status = 'posted' AND doc_date = d::date AND sale_type = 'wholesale'), 0) AS wholesale,
             COALESCE((SELECT SUM(amount) FROM receipts WHERE company_id = $1 AND status = 'posted' AND doc_date = d::date), 0) AS receipts
           FROM generate_series($2::date, $3::date, interval '1 day') d
           ORDER BY d`,
          [companyId, addDays(asOfDate, 1 - chartDays), asOfDate],
        ),
        pool.query(
          `SELECT COUNT(*) FILTER (WHERE expiry_date < $2) AS expired,
             COUNT(*) FILTER (WHERE expiry_date >= $2 AND expiry_date <= $3) AS soon
           FROM stock_lots WHERE company_id = $1 AND qty_on_hand > 0`,
          [companyId, asOfDate, soonDate],
        ),
        pool.query(
          `SELECT l.id, l.product_id, p.name AS product_name, p.sku, u.name AS unit_name, l.batch_no, l.expiry_date, l.qty_on_hand,
             CASE WHEN l.expiry_date < $2 THEN 'expired' ELSE 'expiring_soon' END AS status
           FROM stock_lots l
           JOIN products p ON p.id = l.product_id
           JOIN units u ON u.id = p.unit_id
           WHERE l.company_id = $1 AND l.qty_on_hand > 0 AND l.expiry_date <= $3
           ORDER BY l.expiry_date, p.name, l.id
           LIMIT 10`,
          [companyId, asOfDate, soonDate],
        ),
        pool.query(
          `SELECT
             (SELECT COUNT(*) FROM sale_invoices WHERE company_id = $1 AND status = 'draft') AS sale_invoices,
             (SELECT COUNT(*) FROM purchase_bills WHERE company_id = $1 AND status = 'draft') AS purchase_bills,
             (SELECT COUNT(*) FROM opening_stocks WHERE company_id = $1 AND status = 'draft') AS opening_stocks,
             (SELECT COUNT(*) FROM credit_notes WHERE company_id = $1 AND status = 'draft') AS credit_notes,
             (SELECT COUNT(*) FROM debit_notes WHERE company_id = $1 AND status = 'draft') AS debit_notes,
             (SELECT COUNT(*) FROM receipts r JOIN sale_invoices i ON i.id = r.sale_invoice_id
                WHERE r.company_id = $1 AND r.status = 'draft' AND i.status = 'posted') AS receipts,
             (SELECT COUNT(*) FROM payments p JOIN purchase_bills b ON b.id = p.purchase_bill_id
                WHERE p.company_id = $1 AND p.status = 'draft' AND b.status = 'posted') AS payments`,
          [companyId],
        ),
        pool.query(
          `SELECT * FROM (
             SELECT 'sale_invoice' AS doc_type, i.id, i.doc_no, i.doc_date, i.customer_name AS party_name, i.grand_total AS amount, i.posted_at
             FROM sale_invoices i WHERE i.company_id = $1 AND i.status = 'posted'
             UNION ALL
             SELECT 'purchase_bill', b.id, b.doc_no, b.doc_date, b.supplier_name, b.grand_total, b.posted_at
             FROM purchase_bills b WHERE b.company_id = $1 AND b.status = 'posted'
             UNION ALL
             SELECT 'receipt', r.id, r.doc_no, r.doc_date, i.customer_name, r.amount, r.posted_at
             FROM receipts r JOIN sale_invoices i ON i.id = r.sale_invoice_id WHERE r.company_id = $1 AND r.status = 'posted'
             UNION ALL
             SELECT 'payment', p.id, p.doc_no, p.doc_date, b.supplier_name, p.amount, p.posted_at
             FROM payments p JOIN purchase_bills b ON b.id = p.purchase_bill_id WHERE p.company_id = $1 AND p.status = 'posted'
             UNION ALL
             SELECT 'credit_note', n.id, n.doc_no, n.doc_date, n.customer_name, n.grand_total, n.posted_at
             FROM credit_notes n WHERE n.company_id = $1 AND n.status = 'posted'
             UNION ALL
             SELECT 'debit_note', d.id, d.doc_no, d.doc_date, d.supplier_name, d.grand_total, d.posted_at
             FROM debit_notes d WHERE d.company_id = $1 AND d.status = 'posted'
           ) docs
           ORDER BY posted_at DESC, doc_no DESC
           LIMIT 10`,
          [companyId],
        ),
      ]);

    const outputTax = {
      cgst: num(outSale.rows[0].cgst) - num(outNote.rows[0].cgst),
      sgst: num(outSale.rows[0].sgst) - num(outNote.rows[0].sgst),
      igst: num(outSale.rows[0].igst) - num(outNote.rows[0].igst),
    };
    const inputTax = {
      cgst: num(inBill.rows[0].cgst) - num(inNote.rows[0].cgst),
      sgst: num(inBill.rows[0].sgst) - num(inNote.rows[0].sgst),
      igst: num(inBill.rows[0].igst) - num(inNote.rows[0].igst),
    };
    const outputTotal = money(outputTax.cgst + outputTax.sgst + outputTax.igst);
    const inputTotal = money(inputTax.cgst + inputTax.sgst + inputTax.igst);
    const netLiability = money(outputTotal - inputTotal);

    return {
      asOfDate,
      period,
      fromDate,
      toDate: asOfDate,
      kpis: {
        salesPostedTotal: num(sales.rows[0].total),
        salesRetailTotal: num(sales.rows[0].retail),
        salesWholesaleTotal: num(sales.rows[0].wholesale),
        salesInvoiceCount: num(sales.rows[0].count),
        receiptsTotal: num(receipts.rows[0].total),
        purchasesPostedTotal: num(purchases.rows[0].total),
        purchaseBillCount: num(purchases.rows[0].count),
        customerReceivablesTotal: num(receivables.rows[0].total),
        customersWithDueCount: num(receivables.rows[0].parties),
        unappliedCustomerCreditTotal: num(credit.rows[0].total),
        supplierPayablesTotal: num(payables.rows[0].total),
        openPurchaseBillsCount: num(payables.rows[0].bills),
        netGstPayable: netLiability,
      },
      gstSummary: {
        outputCgst: money(outputTax.cgst),
        outputSgst: money(outputTax.sgst),
        outputIgst: money(outputTax.igst),
        outputTaxTotal: outputTotal,
        inputCgst: money(inputTax.cgst),
        inputSgst: money(inputTax.sgst),
        inputIgst: money(inputTax.igst),
        inputTaxTotal: inputTotal,
        netLiability,
      },
      series: series.rows.map((row) => ({
        date: day(row.date),
        salesTotal: num(row.sales),
        retailTotal: num(row.retail),
        wholesaleTotal: num(row.wholesale),
        receiptsTotal: num(row.receipts),
      })),
      lotAlerts: {
        expiredCount: num(alerts.rows[0].expired),
        expiringSoonCount: num(alerts.rows[0].soon),
        items: alertItems.rows.map((row) => ({
          lotId: row.id as string,
          productId: row.product_id as string,
          productName: row.product_name as string,
          sku: row.sku as string,
          unitName: row.unit_name as string,
          batchNo: (row.batch_no as string | null) ?? null,
          expiryDate: day(row.expiry_date),
          qtyOnHand: num(row.qty_on_hand),
          status: row.status as "expired" | "expiring_soon",
        })),
      },
      draftCounts: {
        saleInvoices: num(drafts.rows[0].sale_invoices),
        purchaseBills: num(drafts.rows[0].purchase_bills),
        openingStocks: num(drafts.rows[0].opening_stocks),
        creditNotes: num(drafts.rows[0].credit_notes),
        debitNotes: num(drafts.rows[0].debit_notes),
        receipts: num(drafts.rows[0].receipts),
        payments: num(drafts.rows[0].payments),
      },
      recentDocuments: recent.rows.map((row) => ({
        docType: row.doc_type as string,
        id: row.id as string,
        docNo: row.doc_no as string,
        docDate: day(row.doc_date),
        partyName: row.party_name as string,
        amount: num(row.amount),
        postedAt: (row.posted_at as Date).toISOString(),
      })),
    };
  }
}

function periodOf(value: unknown): Period {
  if (value === undefined || value === "") return "today";
  if (value !== "today" && value !== "7d" && value !== "month") throw new BadRequestException("period must be today, 7d, or month");
  return value;
}

function chartDaysOf(value: unknown): number {
  if (value === undefined || value === "") return 14;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 7 || parsed > 30) throw new BadRequestException("chartDays must be an integer from 7 to 30");
  return parsed;
}

function num(value: unknown): number {
  return Number(value ?? 0);
}

function money(value: number): number {
  return Math.round(value * 100) / 100;
}

function day(value: Date | string): string {
  if (typeof value === "string") return value.slice(0, 10);
  return `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, "0")}-${String(value.getDate()).padStart(2, "0")}`;
}
