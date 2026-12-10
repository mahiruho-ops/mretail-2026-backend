import { BadRequestException, Injectable, NotFoundException } from "@nestjs/common";
import { isUuid, MembershipService } from "../company/membership.service";
import { dateParam, shopToday } from "../common/dates";
import { Database } from "../db/database";
import { detailsOf } from "../common/payment-details";

const customerBalanceSql = `
  COALESCE((SELECT SUM(i.grand_total) FROM sale_invoices i WHERE i.customer_id = c.id AND i.company_id = c.company_id AND i.status = 'posted'), 0)
  - COALESCE((
    SELECT SUM(r.amount) FROM receipts r
    JOIN sale_invoices i ON i.id = r.sale_invoice_id
    WHERE i.customer_id = c.id AND i.company_id = c.company_id AND r.status = 'posted'
  ), 0)
  - COALESCE((SELECT SUM(n.grand_total) FROM credit_notes n WHERE n.customer_id = c.id AND n.company_id = c.company_id AND n.status = 'posted'), 0)
`;

export const customerCreditSql = `
  COALESCE((
    SELECT SUM(GREATEST(0,
      COALESCE((SELECT SUM(amount) FROM receipts r WHERE r.sale_invoice_id = i.id AND r.status = 'posted'), 0)
      + COALESCE((SELECT SUM(n.grand_total) FROM credit_notes n WHERE n.sale_invoice_id = i.id AND n.status = 'posted'), 0)
      + COALESCE((SELECT SUM(own.amount) FROM sale_credit_applications own WHERE own.sale_invoice_id = i.id), 0)
      - i.grand_total
    ))
    FROM sale_invoices i
    WHERE i.customer_id = c.id AND i.company_id = c.company_id AND i.status = 'posted'
  ), 0)
  - COALESCE((
    SELECT SUM(a.amount) FROM sale_credit_applications a
    JOIN sale_invoices i ON i.id = a.sale_invoice_id
    WHERE i.customer_id = c.id AND i.company_id = c.company_id
  ), 0)
`;

const supplierBalanceSql = `
  COALESCE((SELECT SUM(b.grand_total) FROM purchase_bills b WHERE b.supplier_id = s.id AND b.company_id = s.company_id AND b.status = 'posted'), 0)
  - COALESCE((
    SELECT SUM(p.amount) FROM payments p
    JOIN purchase_bills b ON b.id = p.purchase_bill_id
    WHERE b.supplier_id = s.id AND b.company_id = s.company_id AND p.status = 'posted'
  ), 0)
  - COALESCE((SELECT SUM(d.grand_total) FROM debit_notes d WHERE d.supplier_id = s.id AND d.company_id = s.company_id AND d.status = 'posted'), 0)
`;

export const supplierCreditSql = `
  COALESCE((
    SELECT SUM(GREATEST(0,
      COALESCE((SELECT SUM(amount) FROM payments p WHERE p.purchase_bill_id = b.id AND p.status = 'posted'), 0)
      + COALESCE((SELECT SUM(d.grand_total) FROM debit_notes d WHERE d.purchase_bill_id = b.id AND d.status = 'posted'), 0)
      + COALESCE((SELECT SUM(own.amount) FROM purchase_credit_applications own WHERE own.purchase_bill_id = b.id), 0)
      - b.grand_total
    ))
    FROM purchase_bills b
    WHERE b.supplier_id = s.id AND b.company_id = s.company_id AND b.status = 'posted'
  ), 0)
  - COALESCE((
    SELECT SUM(a.amount) FROM purchase_credit_applications a
    JOIN purchase_bills b ON b.id = a.purchase_bill_id
    WHERE b.supplier_id = s.id AND b.company_id = s.company_id
  ), 0)
`;

export const saleDueSql = `GREATEST(0, i.grand_total
  - COALESCE((SELECT SUM(amount) FROM receipts r WHERE r.sale_invoice_id = i.id AND r.status = 'posted'), 0)
  - COALESCE((SELECT SUM(grand_total) FROM credit_notes n WHERE n.sale_invoice_id = i.id AND n.status = 'posted'), 0)
  - COALESCE((SELECT SUM(amount) FROM sale_credit_applications a WHERE a.sale_invoice_id = i.id), 0))`;

export const billDueSql = `GREATEST(0, b.grand_total
  - COALESCE((SELECT SUM(amount) FROM payments p WHERE p.purchase_bill_id = b.id AND p.status = 'posted'), 0)
  - COALESCE((SELECT SUM(grand_total) FROM debit_notes d WHERE d.purchase_bill_id = b.id AND d.status = 'posted'), 0)
  - COALESCE((SELECT SUM(amount) FROM purchase_credit_applications a WHERE a.purchase_bill_id = b.id), 0))`;

@Injectable()
export class BalanceService {
  constructor(
    private readonly database: Database,
    private readonly membership: MembershipService,
  ) {}

  async customers(userId: string, companyId: string, query: unknown) {
    await this.membership.requireMember(userId, companyId);
    const input = record(query);
    const limit = pageSize(input.limit);
    const offset = pageOffset(input.offset);
    const values: unknown[] = [companyId];
    const where = ["c.company_id = $1"];
    if (typeof input.search === "string" && input.search.trim() !== "") {
      values.push(likePattern(input.search.trim()));
      where.push(`(c.name ILIKE $${values.length} ESCAPE '\\' OR c.phone ILIKE $${values.length} ESCAPE '\\')`);
    }
    return page(
      this.database,
      `SELECT c.id, c.name, c.phone, c.is_cash, (${customerBalanceSql}) AS balance, (${customerCreditSql}) AS unapplied_credit
       FROM customers c
       WHERE ${where.join(" AND ")}`,
      values,
      input.nonZero,
      limit,
      offset,
      (row) => ({
        customerId: String(row.id),
        name: String(row.name),
        phone: String(row.phone),
        isCash: row.is_cash === true,
        balance: Number(row.balance),
        unappliedCredit: Number(row.unapplied_credit),
      }),
    );
  }

  async customer(userId: string, companyId: string, customerId: string, query: unknown = {}) {
    await this.membership.requireMember(userId, companyId);
    if (!isUuid(customerId)) throw new BadRequestException("Invalid customer id");
    const asOfDate = dateParam(record(query).asOfDate, "asOfDate") ?? shopToday();
    const header = await this.database.pool.query(
      `SELECT c.id, c.name, c.phone, c.is_cash, (${customerBalanceSql}) AS balance, (${customerCreditSql}) AS unapplied_credit,
         COALESCE((
           SELECT SUM(n.grand_total) FROM credit_notes n
           WHERE n.company_id = c.company_id AND n.customer_id = c.id AND n.status = 'posted' AND n.doc_date = $3
         ), 0)
         - COALESCE((
           SELECT SUM(a.amount) FROM sale_credit_applications a
           JOIN sale_invoices i ON i.id = a.sale_invoice_id
           WHERE i.company_id = c.company_id AND i.customer_id = c.id AND i.doc_date = $3
         ), 0) AS same_day_credit
       FROM customers c WHERE c.id = $1 AND c.company_id = $2`,
      [customerId, companyId, asOfDate],
    );
    if (!header.rows[0]) throw new NotFoundException("Customer not found");
    const sales = await this.database.pool.query(
      `SELECT i.id, i.doc_no, i.doc_date, i.grand_total,
         COALESCE((SELECT SUM(amount) FROM receipts r WHERE r.sale_invoice_id = i.id AND r.status = 'posted'), 0) AS receipt_total,
         COALESCE((SELECT SUM(grand_total) FROM credit_notes n WHERE n.sale_invoice_id = i.id AND n.status = 'posted'), 0) AS credit_note_total,
         COALESCE((SELECT SUM(amount) FROM sale_credit_applications a WHERE a.sale_invoice_id = i.id), 0) AS credit_applied,
         ${saleDueSql} AS due
       FROM sale_invoices i
       WHERE i.company_id = $1 AND i.customer_id = $2 AND i.status = 'posted'
       ORDER BY i.doc_date, i.doc_no, i.id`,
      [companyId, customerId],
    );
    const receipts = await this.database.pool.query(
      `SELECT r.id, r.doc_no, r.doc_date, r.mode, r.amount, r.sale_invoice_id, i.doc_no AS invoice_doc_no,
         r.reference_no, r.upi_id, r.card_last4, r.card_network
       FROM receipts r
       JOIN sale_invoices i ON i.id = r.sale_invoice_id
       WHERE i.company_id = $1 AND i.customer_id = $2 AND r.status = 'posted'
       ORDER BY r.doc_date, r.doc_no, r.id`,
      [companyId, customerId],
    );
    const creditNotes = await this.database.pool.query(
      `SELECT n.id, n.doc_no, n.doc_date, n.grand_total, n.sale_invoice_id, i.doc_no AS invoice_doc_no
       FROM credit_notes n
       JOIN sale_invoices i ON i.id = n.sale_invoice_id
       WHERE n.company_id = $1 AND n.customer_id = $2 AND n.status = 'posted'
       ORDER BY n.doc_date, n.doc_no, n.id`,
      [companyId, customerId],
    );
    const row = header.rows[0];
    return {
      customerId: String(row.id),
      name: String(row.name),
      phone: String(row.phone),
      isCash: row.is_cash === true,
      balance: Number(row.balance),
      unappliedCredit: Number(row.unapplied_credit),
      asOfDate,
      sameDayCreditAvailable:
        row.is_cash === true ? Math.max(0, Math.min(Number(row.same_day_credit), Number(row.unapplied_credit))) : null,
      sales: sales.rows.map((sale) => ({
        id: String(sale.id),
        docNo: sale.doc_no as string,
        docDate: day(sale.doc_date),
        grandTotal: Number(sale.grand_total),
        receiptTotal: Number(sale.receipt_total),
        creditNoteTotal: Number(sale.credit_note_total),
        creditApplied: Number(sale.credit_applied),
        due: Number(sale.due),
      })),
      receipts: receipts.rows.map((receipt) => ({
        id: String(receipt.id),
        docNo: receipt.doc_no as string,
        docDate: day(receipt.doc_date),
        mode: receipt.mode as string,
        amount: Number(receipt.amount),
        saleInvoiceId: String(receipt.sale_invoice_id),
        saleInvoiceDocNo: receipt.invoice_doc_no as string,
        ...detailsOf(receipt),
      })),
      creditNotes: creditNotes.rows.map((note) => ({
        id: String(note.id),
        docNo: note.doc_no as string,
        docDate: day(note.doc_date),
        grandTotal: Number(note.grand_total),
        saleInvoiceId: String(note.sale_invoice_id),
        saleInvoiceDocNo: note.invoice_doc_no as string,
      })),
    };
  }

  async suppliers(userId: string, companyId: string, query: unknown) {
    await this.membership.requireMember(userId, companyId);
    const input = record(query);
    const limit = pageSize(input.limit);
    const offset = pageOffset(input.offset);
    const values: unknown[] = [companyId];
    const where = ["s.company_id = $1"];
    if (typeof input.search === "string" && input.search.trim() !== "") {
      values.push(likePattern(input.search.trim()));
      where.push(`(s.name ILIKE $${values.length} ESCAPE '\\' OR s.phone ILIKE $${values.length} ESCAPE '\\')`);
    }
    return page(
      this.database,
      `SELECT s.id, s.name, s.phone, (${supplierBalanceSql}) AS balance, (${supplierCreditSql}) AS unapplied_credit
       FROM suppliers s
       WHERE ${where.join(" AND ")}`,
      values,
      input.nonZero,
      limit,
      offset,
      (row) => ({
        supplierId: String(row.id),
        name: String(row.name),
        phone: String(row.phone),
        balance: Number(row.balance),
        unappliedCredit: Number(row.unapplied_credit),
      }),
    );
  }

  async supplier(userId: string, companyId: string, supplierId: string) {
    await this.membership.requireMember(userId, companyId);
    if (!isUuid(supplierId)) throw new BadRequestException("Invalid supplier id");
    const header = await this.database.pool.query(
      `SELECT s.id, s.name, s.phone, (${supplierBalanceSql}) AS balance, (${supplierCreditSql}) AS unapplied_credit
       FROM suppliers s WHERE s.id = $1 AND s.company_id = $2`,
      [supplierId, companyId],
    );
    if (!header.rows[0]) throw new NotFoundException("Supplier not found");
    const bills = await this.database.pool.query(
      `SELECT b.id, b.doc_no, b.doc_date, b.grand_total,
         COALESCE((SELECT SUM(amount) FROM payments p WHERE p.purchase_bill_id = b.id AND p.status = 'posted'), 0) AS payment_total,
         COALESCE((SELECT SUM(grand_total) FROM debit_notes d WHERE d.purchase_bill_id = b.id AND d.status = 'posted'), 0) AS debit_note_total,
         COALESCE((SELECT SUM(amount) FROM purchase_credit_applications a WHERE a.purchase_bill_id = b.id), 0) AS credit_applied,
         ${billDueSql} AS due
       FROM purchase_bills b
       WHERE b.company_id = $1 AND b.supplier_id = $2 AND b.status = 'posted'
       ORDER BY b.doc_date, b.doc_no, b.id`,
      [companyId, supplierId],
    );
    const payments = await this.database.pool.query(
      `SELECT p.id, p.doc_no, p.doc_date, p.mode, p.amount, p.purchase_bill_id, b.doc_no AS bill_doc_no,
         p.reference_no, p.upi_id, p.card_last4, p.card_network
       FROM payments p
       JOIN purchase_bills b ON b.id = p.purchase_bill_id
       WHERE b.company_id = $1 AND b.supplier_id = $2 AND p.status = 'posted'
       ORDER BY p.doc_date, p.doc_no, p.id`,
      [companyId, supplierId],
    );
    const debitNotes = await this.database.pool.query(
      `SELECT d.id, d.doc_no, d.doc_date, d.grand_total, d.purchase_bill_id, b.doc_no AS bill_doc_no
       FROM debit_notes d
       JOIN purchase_bills b ON b.id = d.purchase_bill_id
       WHERE d.company_id = $1 AND d.supplier_id = $2 AND d.status = 'posted'
       ORDER BY d.doc_date, d.doc_no, d.id`,
      [companyId, supplierId],
    );
    const row = header.rows[0];
    return {
      supplierId: String(row.id),
      name: String(row.name),
      phone: String(row.phone),
      balance: Number(row.balance),
      unappliedCredit: Number(row.unapplied_credit),
      bills: bills.rows.map((bill) => ({
        id: String(bill.id),
        docNo: bill.doc_no as string,
        docDate: day(bill.doc_date),
        grandTotal: Number(bill.grand_total),
        paymentTotal: Number(bill.payment_total),
        debitNoteTotal: Number(bill.debit_note_total),
        creditApplied: Number(bill.credit_applied),
        due: Number(bill.due),
      })),
      payments: payments.rows.map((payment) => ({
        id: String(payment.id),
        docNo: payment.doc_no as string,
        docDate: day(payment.doc_date),
        mode: payment.mode as string,
        amount: Number(payment.amount),
        purchaseBillId: String(payment.purchase_bill_id),
        purchaseBillDocNo: payment.bill_doc_no as string,
        ...detailsOf(payment),
      })),
      debitNotes: debitNotes.rows.map((note) => ({
        id: String(note.id),
        docNo: note.doc_no as string,
        docDate: day(note.doc_date),
        grandTotal: Number(note.grand_total),
        purchaseBillId: String(note.purchase_bill_id),
        purchaseBillDocNo: note.bill_doc_no as string,
      })),
    };
  }
}

async function page<T>(
  database: Database,
  inner: string,
  values: unknown[],
  nonZero: unknown,
  limit: number,
  offset: number,
  mapRow: (row: Record<string, unknown>) => T,
) {
  if (nonZero !== undefined && nonZero !== "" && nonZero !== "true" && nonZero !== "false") {
    throw new BadRequestException("nonZero must be true or false");
  }
  const filter = nonZero === "true" ? "WHERE balance <> 0" : "";
  const count = await database.pool.query<{ total: string }>(`SELECT count(*)::text AS total FROM (${inner}) s ${filter}`, values);
  values.push(limit, offset);
  const result = await database.pool.query(
    `SELECT * FROM (${inner}) s ${filter} ORDER BY name, id LIMIT $${values.length - 1} OFFSET $${values.length}`,
    values,
  );
  return {
    items: result.rows.map((row) => mapRow(row)),
    total: Number(count.rows[0].total),
    limit,
    offset,
  };
}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return value as Record<string, unknown>;
}

function likePattern(value: string): string {
  return `%${value.replace(/[\\%_]/g, (char) => `\\${char}`)}%`;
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

function day(value: Date | string): string {
  if (typeof value === "string") return value.slice(0, 10);
  return `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, "0")}-${String(value.getDate()).padStart(2, "0")}`;
}
