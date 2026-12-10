import { BadRequestException, Injectable, NotFoundException } from "@nestjs/common";
import type { PoolClient } from "pg";
import { knownFields } from "../common/body";
import { hsnValue } from "../common/gst";
import { isUuid, MembershipService } from "../company/membership.service";
import { Database } from "../db/database";
import { takeNumbers } from "../common/series";
import { addDateRange, likePattern } from "../common/query";
import { taxLines } from "../common/bill-discount";
import {
  detailsOf,
  detailValues,
  modeOf,
  parsePaymentDetails,
  PAYMENT_DETAIL_FIELDS,
  type PaymentDetails,
  type PaymentMode,
} from "../common/payment-details";

const billFields = ["supplierId", "docDate", "taxMode", "note", "discountAmount", "creditToApply", "lines", "payments"];

type LineInput = {
  productId: string;
  unitId: string;
  qty: number;
  rate: number;
  discountAmount: number;
  mrp: number | null;
  hsn: string | null;
  gstPercent: number | null;
  batchNo: string | null;
  expiryDate: string | null;
};

type PaymentInput = {
  docDate: string | null;
  mode: PaymentMode;
  amount: number;
  note: string;
} & PaymentDetails;

export type PurchaseLine = {
  id: string;
  productId: string;
  productName: string;
  sku: string;
  batchNo: string | null;
  expiryDate: string | null;
  unitId: string;
  unitName: string;
  factor: number;
  qty: number;
  baseQty: number;
  rate: number;
  discountAmount: number;
  billDiscountShare: number;
  mrp: number | null;
  hsn: string;
  gstPercent: number;
  taxableValue: number;
  cgstAmount: number;
  sgstAmount: number;
  igstAmount: number;
  lineTotal: number;
  sortOrder: number;
};

export type BillPayment = {
  id: string;
  status: "draft" | "posted";
  docNo: string | null;
  docDate: string;
  mode: PaymentMode;
  amount: number;
  note: string;
} & PaymentDetails;

export type PurchaseLot = {
  id: string;
  productId: string;
  purchaseLineId: string;
  batchNo: string | null;
  expiryDate: string | null;
  qtyOnHand: number;
  unitCost: number;
  mrp: number | null;
  hsn: string;
  gstPercent: number;
};

export type PurchaseBill = {
  id: string;
  supplierId: string;
  supplierName: string;
  status: "draft" | "posted";
  docNo: string | null;
  docDate: string;
  fy: string | null;
  taxMode: "inclusive" | "exclusive";
  supplyType: "intra" | "inter" | null;
  note: string;
  discountAmount: number;
  creditToApply: number;
  taxableTotal: number;
  cgstTotal: number;
  sgstTotal: number;
  igstTotal: number;
  roundOff: number;
  grandTotal: number;
  lines: PurchaseLine[];
  payments: BillPayment[];
  lots: PurchaseLot[];
};

@Injectable()
export class PurchaseBillService {
  constructor(
    private readonly database: Database,
    private readonly membership: MembershipService,
  ) {}

  async list(userId: string, companyId: string, query: unknown) {
    await this.membership.requireMember(userId, companyId);
    const input = record(query);
    const limit = pageSize(input.limit);
    const offset = pageOffset(input.offset);
    const values: unknown[] = [companyId];
    const where = ["b.company_id = $1"];
    if (input.status !== undefined && input.status !== "") {
      if (input.status !== "draft" && input.status !== "posted") {
        throw new BadRequestException("status must be draft or posted");
      }
      values.push(input.status);
      where.push(`b.status = $${values.length}`);
    }
    if (input.supplierId !== undefined && input.supplierId !== "") {
      values.push(uuidField(input.supplierId, "supplierId"));
      where.push(`b.supplier_id = $${values.length}`);
    }
    if (typeof input.search === "string" && input.search.trim() !== "") {
      values.push(likePattern(input.search.trim()));
      where.push(`(b.doc_no ILIKE $${values.length} ESCAPE '\\' OR COALESCE(b.supplier_name, s.name) ILIKE $${values.length} ESCAPE '\\')`);
    }
    addDateRange(where, values, input, "b.doc_date");
    const filter = where.join(" AND ");
    const count = await this.database.pool.query<{ total: string }>(
      `SELECT count(*)::text AS total FROM purchase_bills b JOIN suppliers s ON s.id = b.supplier_id WHERE ${filter}`,
      values,
    );
    values.push(limit, offset);
    const result = await this.database.pool.query(
      `SELECT b.id, b.status, b.doc_no, b.doc_date, b.grand_total, b.supply_type, b.supplier_id,
         COALESCE(b.supplier_name, s.name) AS supplier_name,
         CASE WHEN b.status = 'posted' THEN GREATEST(0, b.grand_total
           - COALESCE((SELECT SUM(amount) FROM payments p WHERE p.purchase_bill_id = b.id AND p.status = 'posted'), 0)
           - COALESCE((SELECT SUM(grand_total) FROM debit_notes d WHERE d.purchase_bill_id = b.id AND d.status = 'posted'), 0)
           - COALESCE((SELECT SUM(amount) FROM purchase_credit_applications a WHERE a.purchase_bill_id = b.id), 0)) END AS due
       FROM purchase_bills b
       JOIN suppliers s ON s.id = b.supplier_id
       WHERE ${filter}
       ORDER BY b.doc_date DESC, b.created_at DESC
       LIMIT $${values.length - 1} OFFSET $${values.length}`,
      values,
    );
    return {
      items: result.rows.map((row) => ({
        id: row.id as string,
        status: row.status as "draft" | "posted",
        docNo: row.doc_no as string | null,
        docDate: day(row.doc_date),
        grandTotal: Number(row.grand_total),
        supplyType: (row.supply_type as "intra" | "inter" | null) ?? null,
        due: row.due === null ? null : Number(row.due),
        supplierId: row.supplier_id as string,
        supplierName: row.supplier_name as string,
      })),
      total: Number(count.rows[0].total),
      limit,
      offset,
    };
  }

  async get(userId: string, companyId: string, id: string): Promise<PurchaseBill> {
    await this.membership.requireMember(userId, companyId);
    return this.hydrate(companyId, id);
  }

  async create(userId: string, companyId: string, body: unknown): Promise<PurchaseBill> {
    await this.membership.requireOwner(userId, companyId);
    const input = knownFields(objectBody(body), billFields);
    const supplierId = uuidField(input.supplierId, "supplierId");
    const docDate = isoDate(input.docDate, "docDate");
    const taxMode = "taxMode" in input ? taxModeOf(input.taxMode) : "exclusive";
    const note = "note" in input ? text(input.note, "note") : "";
    const discountAmount = "discountAmount" in input ? money(input.discountAmount, "discountAmount", true) : 0;
    const creditToApply = "creditToApply" in input ? money(input.creditToApply, "creditToApply", true) : 0;
    const lines = "lines" in input ? lineInputs(input.lines) : [];
    const payments = "payments" in input ? paymentInputs(input.payments) : [];
    const client = await this.database.pool.connect();
    try {
      await client.query("BEGIN");
      await assertSupplier(client, companyId, supplierId);
      const inserted = await client.query<{ id: string }>(
        `INSERT INTO purchase_bills (company_id, supplier_id, doc_date, tax_mode, note, discount_amount, credit_to_apply, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
        [companyId, supplierId, docDate, taxMode, note, discountAmount, creditToApply, userId],
      );
      await insertLines(client, companyId, inserted.rows[0].id, lines);
      await insertPayments(client, companyId, inserted.rows[0].id, userId, docDate, payments);
      await assertNotExpired(client, inserted.rows[0].id);
      await recalculate(client, inserted.rows[0].id);
      await assertWithinMrp(client, inserted.rows[0].id);
      await client.query("COMMIT");
      return this.hydrate(companyId, inserted.rows[0].id);
    } catch (error) {
      await client.query("ROLLBACK");
      throw mapError(error);
    } finally {
      client.release();
    }
  }

  async update(userId: string, companyId: string, id: string, body: unknown): Promise<PurchaseBill> {
    await this.membership.requireOwner(userId, companyId);
    const input = knownFields(objectBody(body), billFields);
    const client = await this.database.pool.connect();
    try {
      await client.query("BEGIN");
      const header = await lockDraft(client, companyId, id);
      if ("supplierId" in input) {
        const supplierId = uuidField(input.supplierId, "supplierId");
        await assertSupplier(client, companyId, supplierId);
        await client.query("UPDATE purchase_bills SET supplier_id = $2 WHERE id = $1", [id, supplierId]);
      }
      if ("docDate" in input) {
        await client.query("UPDATE purchase_bills SET doc_date = $2 WHERE id = $1", [id, isoDate(input.docDate, "docDate")]);
      }
      if ("taxMode" in input) {
        await client.query("UPDATE purchase_bills SET tax_mode = $2 WHERE id = $1", [id, taxModeOf(input.taxMode)]);
      }
      if ("note" in input) {
        await client.query("UPDATE purchase_bills SET note = $2 WHERE id = $1", [id, text(input.note, "note")]);
      }
      if ("discountAmount" in input) {
        await client.query("UPDATE purchase_bills SET discount_amount = $2 WHERE id = $1", [id, money(input.discountAmount, "discountAmount", true)]);
      }
      if ("creditToApply" in input) {
        await client.query("UPDATE purchase_bills SET credit_to_apply = $2 WHERE id = $1", [id, money(input.creditToApply, "creditToApply", true)]);
      }
      if ("lines" in input) {
        await client.query("DELETE FROM purchase_lines WHERE purchase_bill_id = $1", [id]);
        await insertLines(client, companyId, id, lineInputs(input.lines));
      }
      if ("payments" in input) {
        await client.query("DELETE FROM payments WHERE purchase_bill_id = $1 AND status = 'draft'", [id]);
        const bill = await client.query<{ doc_date: Date | string }>("SELECT doc_date FROM purchase_bills WHERE id = $1", [id]);
        await insertPayments(client, companyId, id, userId, day(bill.rows[0].doc_date), paymentInputs(input.payments));
      }
      const touched = billFields.some((key) => key in input);
      if (!touched) throw new BadRequestException("No fields to update");
      await assertNotExpired(client, id);
      await recalculate(client, id);
      await assertWithinMrp(client, id);
      await client.query("UPDATE purchase_bills SET updated_at = now() WHERE id = $1", [id]);
      await client.query("COMMIT");
      return this.hydrate(companyId, header.id);
    } catch (error) {
      await client.query("ROLLBACK");
      throw mapError(error);
    } finally {
      client.release();
    }
  }

  async remove(userId: string, companyId: string, id: string): Promise<{ id: string }> {
    await this.membership.requireOwner(userId, companyId);
    const client = await this.database.pool.connect();
    try {
      await client.query("BEGIN");
      await lockDraft(client, companyId, id);
      await client.query("DELETE FROM purchase_bills WHERE id = $1", [id]);
      await client.query("COMMIT");
      return { id };
    } catch (error) {
      await client.query("ROLLBACK");
      throw mapError(error);
    } finally {
      client.release();
    }
  }

  async post(userId: string, companyId: string, id: string): Promise<PurchaseBill> {
    await this.membership.requireOwner(userId, companyId);
    const client = await this.database.pool.connect();
    try {
      await client.query("BEGIN");
      const header = await lockDraft(client, companyId, id);
      const lines = await client.query<{ batch_no: string | null; expiry_date: Date | string | null; type: string; track_batch: boolean; track_expiry: boolean; is_active: boolean }>(
        `SELECT l.batch_no, l.expiry_date, p.type, p.track_batch, p.track_expiry, p.is_active
         FROM purchase_lines l JOIN products p ON p.id = l.product_id
         WHERE l.purchase_bill_id = $1`,
        [id],
      );
      if (lines.rows.length === 0) throw new BadRequestException("Purchase bill needs a line");
      for (const line of lines.rows) {
        if (line.type !== "physical" || !line.is_active) {
          throw new BadRequestException("purchase lines must be active physical products");
        }
        if (line.track_batch && !line.batch_no) throw new BadRequestException("batch number is required");
        if (line.track_expiry && !line.expiry_date) throw new BadRequestException("expiry date is required");
      }
      await assertSupplier(client, companyId, header.supplier_id);
      await assertNotExpired(client, id);
      await recalculate(client, id);
      await assertWithinMrp(client, id);
      const due = await client.query<{ over: boolean; credit: string; supplier_id: string }>(
        `SELECT
           (credit_to_apply + COALESCE((SELECT SUM(amount) FROM payments WHERE purchase_bill_id = b.id), 0)) > grand_total AS over,
           credit_to_apply::text AS credit, supplier_id
         FROM purchase_bills b WHERE id = $1`,
        [id],
      );
      if (due.rows[0].over) throw new BadRequestException("payment exceeds the bill due");
      await client.query(
        `INSERT INTO stock_lots (
           company_id, product_id, purchase_line_id, batch_no, expiry_date, qty_on_hand, unit_cost, mrp, hsn, gst_percent
         )
         SELECT $2, product_id, id, batch_no, expiry_date, base_qty,
           CASE WHEN base_qty = 0 THEN 0 ELSE round(taxable_value / base_qty, 2) END,
           round(mrp / factor, 4), hsn, gst_percent
         FROM purchase_lines WHERE purchase_bill_id = $1`,
        [id, companyId],
      );
      const payments = await client.query<{ id: string; doc_date: Date | string }>(
        `SELECT id, doc_date FROM payments WHERE purchase_bill_id = $1 AND status = 'draft' ORDER BY created_at, id`,
        [id],
      );
      const byYear = new Map<string, string[]>();
      for (const payment of payments.rows) {
        const fy = financialYear(day(payment.doc_date));
        byYear.set(fy, [...(byYear.get(fy) ?? []), payment.id]);
      }
      for (const [fy, ids] of byYear) {
        const numbers = await takeNumbers(client, companyId, "payment", fy, ids.length);
        for (const [index, paymentId] of ids.entries()) {
          await client.query(
            `UPDATE payments
             SET status = 'posted', doc_no = $2, fy = $3, posted_by = $4, posted_at = now()
             WHERE id = $1`,
            [paymentId, numbers[index], fy, userId],
          );
        }
      }
      if (Number(due.rows[0].credit) > 0) {
        await client.query(
          `SELECT id FROM purchase_bills
           WHERE company_id = $1 AND supplier_id = $2 AND status = 'posted'
           ORDER BY id
           FOR UPDATE`,
          [companyId, due.rows[0].supplier_id],
        );
        const available = await unappliedCredit(client, companyId, due.rows[0].supplier_id);
        if (Number(due.rows[0].credit) > available) {
          throw new BadRequestException("supplier credit is not available");
        }
        await client.query(
          "INSERT INTO purchase_credit_applications (purchase_bill_id, amount) VALUES ($1, $2)",
          [id, due.rows[0].credit],
        );
      }
      const billFy = financialYear(day(header.doc_date));
      const [docNo] = await takeNumbers(client, companyId, "purchase_bill", billFy, 1);
      await client.query(
        `UPDATE purchase_bills b
         SET status = 'posted', doc_no = $2, fy = $3,
           supply_type = CASE
             WHEN sup.state_code IS NULL OR trim(sup.state_code) = trim(co.state_code) THEN 'intra'
             ELSE 'inter'
           END,
           supplier_name = sup.name, supplier_gstin = sup.gstin, supplier_address = sup.address,
           supplier_state_code = sup.state_code, supplier_state_name = sup.state_name,
           company_legal_name = co.legal_name, company_address = co.address,
           company_state_code = co.state_code, company_gstin = co.gstin,
           posted_by = $4, posted_at = now(), updated_at = now()
         FROM suppliers sup, company co
         WHERE b.id = $1 AND sup.id = b.supplier_id AND co.id = b.company_id`,
        [id, docNo, billFy, userId],
      );
      await client.query("COMMIT");
      return this.hydrate(companyId, id);
    } catch (error) {
      await client.query("ROLLBACK");
      throw mapError(error);
    } finally {
      client.release();
    }
  }

  private async hydrate(companyId: string, id: string): Promise<PurchaseBill> {
    if (!isUuid(id)) throw new BadRequestException("Invalid purchase bill id");
    const header = await this.database.pool.query(
      `SELECT b.*, s.name AS live_supplier_name
       FROM purchase_bills b JOIN suppliers s ON s.id = b.supplier_id
       WHERE b.id = $1 AND b.company_id = $2`,
      [id, companyId],
    );
    if (!header.rows[0]) throw new NotFoundException("Purchase bill not found");
    const row = header.rows[0];
    const lines = await this.database.pool.query(
      `SELECT * FROM purchase_lines WHERE purchase_bill_id = $1 ORDER BY sort_order, id`,
      [id],
    );
    const payments = await this.database.pool.query(
      `SELECT * FROM payments WHERE purchase_bill_id = $1 ORDER BY created_at, id`,
      [id],
    );
    const lots =
      row.status === "posted" && lines.rows.length > 0
        ? await this.database.pool.query(
            `SELECT * FROM stock_lots WHERE purchase_line_id = ANY($1::uuid[]) ORDER BY created_at, id`,
            [lines.rows.map((line) => line.id as string)],
          )
        : { rows: [] };
    return {
      id: row.id,
      supplierId: row.supplier_id,
      supplierName: row.supplier_name ?? row.live_supplier_name,
      status: row.status,
      docNo: row.doc_no,
      docDate: day(row.doc_date),
      fy: row.fy,
      taxMode: row.tax_mode,
      supplyType: row.supply_type,
      note: row.note,
      discountAmount: Number(row.discount_amount),
      creditToApply: Number(row.credit_to_apply),
      taxableTotal: Number(row.taxable_total),
      cgstTotal: Number(row.cgst_total),
      sgstTotal: Number(row.sgst_total),
      igstTotal: Number(row.igst_total),
      roundOff: Number(row.round_off),
      grandTotal: Number(row.grand_total),
      lines: lines.rows.map(toLine),
      payments: payments.rows.map(toPayment),
      lots: lots.rows.map(toLot),
    };
  }
}

async function recalculate(client: PoolClient, billId: string): Promise<void> {
  await taxLines(
    client,
    {
      header: "purchase_bills",
      lines: "purchase_lines",
      foreignKey: "purchase_bill_id",
      context: `
        SELECT b.tax_mode, b.discount_amount AS bill_discount,
          CASE WHEN s.state_code IS NULL OR trim(s.state_code) = trim(c.state_code) THEN true ELSE false END AS intra
        FROM purchase_bills b
        JOIN suppliers s ON s.id = b.supplier_id
        JOIN company c ON c.id = b.company_id
        WHERE b.id = $1`,
    },
    billId,
  );
}

// MRP is GST-inclusive, so the cap is on the line total after both discounts and tax.
async function assertWithinMrp(client: PoolClient, billId: string): Promise<void> {
  const result = await client.query<{ sort_order: number; product_name: string; line_total: string; cap: string; mrp: string }>(
    `SELECT sort_order, product_name, line_total::text, round(qty * mrp, 2)::text AS cap, mrp::text
     FROM purchase_lines
     WHERE purchase_bill_id = $1 AND mrp IS NOT NULL AND line_total > round(qty * mrp, 2)
     ORDER BY sort_order, id
     LIMIT 1`,
    [billId],
  );
  const line = result.rows[0];
  if (line) {
    throw new BadRequestException(
      `Line ${line.sort_order + 1} (${line.product_name}): purchase total including GST (${line.line_total}) exceeds MRP cap (${line.cap}, MRP ${line.mrp}/unit)`,
    );
  }
}

async function unappliedCredit(client: PoolClient, companyId: string, supplierId: string): Promise<number> {
  const result = await client.query<{ available: string }>(
    `SELECT (
       COALESCE((
         SELECT SUM(GREATEST(0,
           COALESCE((SELECT SUM(amount) FROM payments p WHERE p.purchase_bill_id = b.id AND p.status = 'posted'), 0)
           + COALESCE((SELECT SUM(grand_total) FROM debit_notes d WHERE d.purchase_bill_id = b.id AND d.status = 'posted'), 0)
           + COALESCE((SELECT SUM(amount) FROM purchase_credit_applications own WHERE own.purchase_bill_id = b.id), 0)
           - b.grand_total
         ))
         FROM purchase_bills b
         WHERE b.company_id = $1 AND b.supplier_id = $2 AND b.status = 'posted'
       ), 0)
       - COALESCE((
         SELECT SUM(a.amount)
         FROM purchase_credit_applications a
         JOIN purchase_bills b ON b.id = a.purchase_bill_id
         WHERE b.company_id = $1 AND b.supplier_id = $2
       ), 0)
     )::text AS available`,
    [companyId, supplierId],
  );
  return Number(result.rows[0].available);
}

async function assertSupplier(client: PoolClient, companyId: string, supplierId: string): Promise<void> {
  const result = await client.query<{ is_active: boolean }>(
    "SELECT is_active FROM suppliers WHERE id = $1 AND company_id = $2",
    [supplierId, companyId],
  );
  if (!result.rows[0] || !result.rows[0].is_active) {
    throw new BadRequestException("supplier must be an active supplier of this shop");
  }
}

async function assertNotExpired(client: PoolClient, billId: string): Promise<void> {
  const result = await client.query<{ sort_order: number; product_name: string }>(
    `SELECT l.sort_order, l.product_name
     FROM purchase_lines l JOIN purchase_bills b ON b.id = l.purchase_bill_id
     WHERE b.id = $1 AND l.expiry_date < b.doc_date
     ORDER BY l.sort_order
     LIMIT 1`,
    [billId],
  );
  const line = result.rows[0];
  if (line) {
    throw new BadRequestException(`lines[${line.sort_order}] (${line.product_name}): expiry date is before the bill date; expired stock cannot be bought`);
  }
}

async function insertLines(client: PoolClient, companyId: string, billId: string, lines: LineInput[]): Promise<void> {
  for (const [index, line] of lines.entries()) {
    const inserted = await client.query<{ track_batch: boolean; track_expiry: boolean }>(
      `WITH inserted AS (
         INSERT INTO purchase_lines (
           purchase_bill_id, product_id, batch_no, expiry_date, unit_id, unit_name, factor,
           qty, base_qty, rate, discount_amount, mrp, hsn, gst_percent, product_name, sku, sort_order
         )
         SELECT $1, p.id, $4, $5, u.id, u.name, u.factor,
           $6, round($6 * u.factor, 3), $7, $8, $13, COALESCE($9, p.hsn), COALESCE($10, p.gst_percent), p.name, p.sku, $11
         FROM products p
         JOIN units u ON u.id = $3 AND u.company_id = p.company_id
         WHERE p.id = $2 AND p.company_id = $12 AND p.type = 'physical' AND p.is_active
         RETURNING product_id
       )
       SELECT p.track_batch, p.track_expiry FROM inserted JOIN products p ON p.id = inserted.product_id`,
      [billId, line.productId, line.unitId, line.batchNo, line.expiryDate, line.qty, line.rate, line.discountAmount, line.hsn, line.gstPercent, index, companyId, line.mrp],
    );
    if (!inserted.rows[0]) throw new BadRequestException("line needs an active physical product and a unit of this shop");
    if (inserted.rows[0].track_batch && !line.batchNo) throw new BadRequestException("batch number is required");
    if (inserted.rows[0].track_expiry && !line.expiryDate) throw new BadRequestException("expiry date is required");
  }
}

async function insertPayments(client: PoolClient, companyId: string, billId: string, userId: string, billDate: string, payments: PaymentInput[]): Promise<void> {
  for (const payment of payments) {
    await client.query(
      `INSERT INTO payments (company_id, purchase_bill_id, doc_date, mode, amount, note, created_by, reference_no, upi_id, card_last4, card_network)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
      [companyId, billId, payment.docDate ?? billDate, payment.mode, payment.amount, payment.note, userId, ...detailValues(payment)],
    );
  }
}

async function lockDraft(client: PoolClient, companyId: string, id: string): Promise<{ id: string; supplier_id: string; doc_date: Date | string }> {
  if (!isUuid(id)) throw new BadRequestException("Invalid purchase bill id");
  const result = await client.query<{ id: string; supplier_id: string; doc_date: Date | string; status: string }>(
    "SELECT id, supplier_id, doc_date, status FROM purchase_bills WHERE id = $1 AND company_id = $2 FOR UPDATE",
    [id, companyId],
  );
  if (!result.rows[0]) throw new NotFoundException("Purchase bill not found");
  if (result.rows[0].status !== "draft") throw new BadRequestException("posted purchase bill cannot be changed");
  return result.rows[0];
}

function toLine(row: Record<string, unknown>): PurchaseLine {
  return {
    id: String(row.id),
    productId: String(row.product_id),
    productName: String(row.product_name),
    sku: String(row.sku),
    batchNo: (row.batch_no as string | null) ?? null,
    expiryDate: row.expiry_date ? day(row.expiry_date as Date | string) : null,
    unitId: String(row.unit_id),
    unitName: String(row.unit_name),
    factor: Number(row.factor),
    qty: Number(row.qty),
    baseQty: Number(row.base_qty),
    rate: Number(row.rate),
    discountAmount: Number(row.discount_amount),
    billDiscountShare: Number(row.bill_discount_share),
    mrp: row.mrp === null ? null : Number(row.mrp),
    hsn: String(row.hsn),
    gstPercent: Number(row.gst_percent),
    taxableValue: Number(row.taxable_value),
    cgstAmount: Number(row.cgst_amount),
    sgstAmount: Number(row.sgst_amount),
    igstAmount: Number(row.igst_amount),
    lineTotal: Number(row.line_total),
    sortOrder: Number(row.sort_order),
  };
}

function toPayment(row: Record<string, unknown>): BillPayment {
  return {
    id: String(row.id),
    status: row.status as "draft" | "posted",
    docNo: (row.doc_no as string | null) ?? null,
    docDate: day(row.doc_date as Date | string),
    mode: row.mode as BillPayment["mode"],
    amount: Number(row.amount),
    note: String(row.note),
    ...detailsOf(row),
  };
}

function toLot(row: Record<string, unknown>): PurchaseLot {
  return {
    id: String(row.id),
    productId: String(row.product_id),
    purchaseLineId: String(row.purchase_line_id),
    batchNo: (row.batch_no as string | null) ?? null,
    expiryDate: row.expiry_date ? day(row.expiry_date as Date | string) : null,
    qtyOnHand: Number(row.qty_on_hand),
    unitCost: Number(row.unit_cost),
    mrp: row.mrp === null ? null : Number(row.mrp),
    hsn: String(row.hsn),
    gstPercent: Number(row.gst_percent),
  };
}

function lineInputs(value: unknown): LineInput[] {
  if (!Array.isArray(value)) throw new BadRequestException("lines must be a list");
  return value.map((entry, index) => {
    const line = knownFields(
      objectBody(entry),
      ["productId", "unitId", "qty", "rate", "discountAmount", "mrp", "hsn", "gstPercent", "batchNo", "expiryDate"],
      `lines[${index}]`,
    );
    const qty = decimal(line.qty, "qty", 3, false);
    const rate = money(line.rate, "rate", true);
    const discountAmount = "discountAmount" in line ? money(line.discountAmount, "discountAmount", true) : 0;
    if (discountAmount - qty * rate > 0.001) throw new BadRequestException("discount cannot exceed qty * rate");
    return {
      productId: uuidField(line.productId, "productId"),
      unitId: uuidField(line.unitId, "unitId"),
      qty,
      rate,
      discountAmount,
      mrp: "mrp" in line && line.mrp !== null ? money(line.mrp, "mrp", true) : null,
      hsn: "hsn" in line && line.hsn !== null ? hsnValue(line.hsn) : null,
      gstPercent: "gstPercent" in line ? gst(line.gstPercent) : null,
      batchNo: "batchNo" in line ? blankToNull(text(line.batchNo, "batchNo")) : null,
      expiryDate: "expiryDate" in line && line.expiryDate !== null && line.expiryDate !== "" ? isoDate(line.expiryDate, "expiryDate") : null,
    };
  });
}

function paymentInputs(value: unknown): PaymentInput[] {
  if (!Array.isArray(value)) throw new BadRequestException("payments must be a list");
  return value.map((entry, index) => {
    const payment = knownFields(objectBody(entry), ["mode", "amount", "docDate", "note", ...PAYMENT_DETAIL_FIELDS], `payments[${index}]`);
    const mode = modeOf(payment.mode);
    return {
      docDate: "docDate" in payment && payment.docDate !== null && payment.docDate !== "" ? isoDate(payment.docDate, "docDate") : null,
      mode,
      amount: money(payment.amount, "amount", false),
      note: "note" in payment ? text(payment.note, "note") : "",
      ...parsePaymentDetails(payment, mode),
    };
  });
}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return value as Record<string, unknown>;
}

function objectBody(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new BadRequestException("Expected an object");
  return value as Record<string, unknown>;
}

function text(value: unknown, field: string): string {
  if (typeof value !== "string") throw new BadRequestException(`${field} must be a string`);
  return value.trim();
}

function blankToNull(value: string): string | null {
  return value === "" ? null : value;
}

function uuidField(value: unknown, field: string): string {
  if (typeof value !== "string" || !isUuid(value)) throw new BadRequestException(`${field} must be an id`);
  return value;
}

function taxModeOf(value: unknown): "inclusive" | "exclusive" {
  if (value !== "inclusive" && value !== "exclusive") throw new BadRequestException("taxMode must be inclusive or exclusive");
  return value;
}

function gst(value: unknown): number {
  if (value !== 0 && value !== 5 && value !== 12 && value !== 18 && value !== 28) {
    throw new BadRequestException("gstPercent must be 0, 5, 12, 18, or 28");
  }
  return value;
}

function money(value: unknown, field: string, allowZero: boolean): number {
  return decimal(value, field, 2, allowZero);
}

function decimal(value: unknown, field: string, places: number, allowZero: boolean): number {
  if (typeof value !== "number" || !Number.isFinite(value) || (allowZero ? value < 0 : value <= 0)) {
    throw new BadRequestException(allowZero ? `${field} must be zero or greater` : `${field} must be greater than 0`);
  }
  const scale = 10 ** places;
  if (Math.abs(value * scale - Math.round(value * scale)) > 1e-6) {
    throw new BadRequestException(`${field} supports at most ${places} decimal places`);
  }
  return value;
}

function isoDate(value: unknown, field: string): string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new BadRequestException(`${field} must be a date`);
  const year = Number(value.slice(0, 4));
  const month = Number(value.slice(5, 7));
  const date = Number(value.slice(8, 10));
  const parsed = new Date(Date.UTC(year, month - 1, date));
  if (parsed.getUTCFullYear() !== year || parsed.getUTCMonth() !== month - 1 || parsed.getUTCDate() !== date) {
    throw new BadRequestException(`${field} must be a date`);
  }
  return value;
}

function financialYear(iso: string): string {
  const year = Number(iso.slice(0, 4));
  const month = Number(iso.slice(5, 7));
  const start = month >= 4 ? year : year - 1;
  return `${start}-${String((start + 1) % 100).padStart(2, "0")}`;
}

function day(value: Date | string): string {
  if (typeof value === "string") return value.slice(0, 10);
  return `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, "0")}-${String(value.getDate()).padStart(2, "0")}`;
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

function mapError(error: unknown): Error {
  if (error instanceof BadRequestException || error instanceof NotFoundException) return error;
  if (!error || typeof error !== "object" || !("code" in error)) {
    return error instanceof Error ? error : new Error("Purchase bill save failed");
  }
  const pg = error as { code: string; message?: string };
  if (pg.code === "P0001" || pg.code === "23514" || pg.code === "23503" || pg.code === "23502") {
    return new BadRequestException(pg.message ?? "Invalid purchase bill");
  }
  return error instanceof Error ? error : new Error("Purchase bill save failed");
}
