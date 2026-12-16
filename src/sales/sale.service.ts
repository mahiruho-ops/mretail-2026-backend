import { BadRequestException, ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import type { PoolClient } from "pg";
import { knownFields } from "../common/body";
import { isUuid, MembershipService } from "../company/membership.service";
import { Database } from "../db/database";
import { takeNumbers, type DocType } from "../common/series";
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

type ReceiptInput = { docDate: string | null; mode: PaymentMode; amount: number; note: string } & PaymentDetails;

type RequestLine = {
  productId: string;
  unitId: string;
  qty: number;
  rate: number;
  discountAmount: number;
  gstPercent: number | null;
  lotId: string | null;
};

type Slice = {
  lotId: string | null;
  hsn: string;
  gstPercent: number;
  qty: string;
  discount: string;
};

export type SaleLine = {
  id: string;
  productId: string;
  productName: string;
  sku: string;
  lotId: string | null;
  batchNo: string | null;
  expiryDate: string | null;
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

export type SaleReceipt = {
  id: string;
  status: "draft" | "posted";
  docNo: string | null;
  docDate: string;
  mode: PaymentMode;
  amount: number;
  note: string;
} & PaymentDetails;

export type SaleInvoice = {
  id: string;
  customerId: string;
  customerName: string;
  staffId: string | null;
  staffName: string | null;
  status: "draft" | "posted";
  docNo: string | null;
  docDate: string;
  fy: string | null;
  saleType: "retail" | "wholesale";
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
  lines: SaleLine[];
  receipts: SaleReceipt[];
};

const saleFields = ["customerId", "staffId", "docDate", "saleType", "taxMode", "note", "discountAmount", "creditToApply", "lines", "receipts"];

@Injectable()
export class SaleService {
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
    const where = ["i.company_id = $1"];
    if (input.status !== undefined && input.status !== "") {
      if (input.status !== "draft" && input.status !== "posted") throw new BadRequestException("status must be draft or posted");
      values.push(input.status);
      where.push(`i.status = $${values.length}`);
    }
    if (input.customerId !== undefined && input.customerId !== "") {
      values.push(uuidField(input.customerId, "customerId"));
      where.push(`i.customer_id = $${values.length}`);
    }
    if (input.staffId !== undefined && input.staffId !== "") {
      values.push(uuidField(input.staffId, "staffId"));
      where.push(`i.staff_id = $${values.length}`);
    }
    if (input.saleType !== undefined && input.saleType !== "") {
      values.push(saleTypeOf(input.saleType));
      where.push(`i.sale_type = $${values.length}`);
    }
    if (typeof input.search === "string" && input.search.trim() !== "") {
      values.push(likePattern(input.search.trim()));
      where.push(`(i.doc_no ILIKE $${values.length} ESCAPE '\\' OR COALESCE(i.customer_name, c.name) ILIKE $${values.length} ESCAPE '\\')`);
    }
    addDateRange(where, values, input, "i.doc_date");
    const filter = where.join(" AND ");
    const count = await this.database.pool.query<{ total: string }>(
      `SELECT count(*)::text AS total FROM sale_invoices i JOIN customers c ON c.id = i.customer_id WHERE ${filter}`,
      values,
    );
    values.push(limit, offset);
    const result = await this.database.pool.query(
      `SELECT i.id, i.status, i.doc_no, i.doc_date, i.grand_total, i.sale_type, i.supply_type, i.customer_id,
         COALESCE(i.customer_name, c.name) AS customer_name, i.staff_id, COALESCE(i.staff_name, s.name) AS staff_name,
         CASE WHEN i.status = 'posted' THEN GREATEST(0, i.grand_total
           - COALESCE((SELECT SUM(amount) FROM receipts r WHERE r.sale_invoice_id = i.id AND r.status = 'posted'), 0)
           - COALESCE((SELECT SUM(grand_total) FROM credit_notes n WHERE n.sale_invoice_id = i.id AND n.status = 'posted'), 0)
           - COALESCE((SELECT SUM(amount) FROM sale_credit_applications a WHERE a.sale_invoice_id = i.id), 0)) END AS due
       FROM sale_invoices i
       JOIN customers c ON c.id = i.customer_id
       LEFT JOIN staff s ON s.id = i.staff_id
       WHERE ${filter}
       ORDER BY i.doc_date DESC, i.created_at DESC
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
        saleType: row.sale_type as "retail" | "wholesale",
        supplyType: (row.supply_type as "intra" | "inter" | null) ?? null,
        due: row.due === null ? null : Number(row.due),
        customerId: row.customer_id as string,
        customerName: row.customer_name as string,
        staffId: (row.staff_id as string | null) ?? null,
        staffName: (row.staff_name as string | null) ?? null,
      })),
      total: Number(count.rows[0].total),
      limit,
      offset,
    };
  }

  async get(userId: string, companyId: string, id: string): Promise<SaleInvoice> {
    await this.membership.requireMember(userId, companyId);
    return this.hydrate(companyId, id);
  }

  async create(userId: string, companyId: string, body: unknown): Promise<SaleInvoice> {
    await this.membership.requireOwner(userId, companyId);
    const input = knownFields(objectBody(body), saleFields);
    const customerId = uuidField(input.customerId, "customerId");
    const staffId = "staffId" in input ? nullableUuid(input.staffId, "staffId") : null;
    const docDate = isoDate(input.docDate, "docDate");
    const saleType = "saleType" in input ? saleTypeOf(input.saleType) : "retail";
    const note = "note" in input ? text(input.note, "note") : "";
    const discountAmount = "discountAmount" in input ? money(input.discountAmount, "discountAmount", true) : 0;
    const creditToApply = "creditToApply" in input ? money(input.creditToApply, "creditToApply", true) : 0;
    const lines = "lines" in input ? lineInputs(input.lines) : [];
    const receipts = "receipts" in input ? receiptInputs(input.receipts) : [];
    const client = await this.database.pool.connect();
    try {
      await client.query("BEGIN");
      await assertCustomer(client, companyId, customerId);
      if (staffId) await assertStaff(client, companyId, staffId);
      const taxMode = "taxMode" in input ? taxModeOf(input.taxMode) : await defaultTaxMode(client, companyId, saleType);
      const inserted = await client.query<{ id: string }>(
        `INSERT INTO sale_invoices (company_id, customer_id, staff_id, doc_date, sale_type, tax_mode, note, discount_amount, credit_to_apply, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
         RETURNING id`,
        [companyId, customerId, staffId, docDate, saleType, taxMode, note, discountAmount, creditToApply, userId],
      );
      await insertLines(client, companyId, inserted.rows[0].id, docDate, lines);
      await seriesOf(client, companyId, inserted.rows[0].id);
      await insertReceipts(client, companyId, inserted.rows[0].id, userId, docDate, receipts);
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

  async update(userId: string, companyId: string, id: string, body: unknown): Promise<SaleInvoice> {
    await this.membership.requireOwner(userId, companyId);
    const input = knownFields(objectBody(body), saleFields);
    const client = await this.database.pool.connect();
    try {
      await client.query("BEGIN");
      const header = await lockDraft(client, companyId, id);
      if ("customerId" in input) {
        const customerId = uuidField(input.customerId, "customerId");
        await assertCustomer(client, companyId, customerId);
        await client.query("UPDATE sale_invoices SET customer_id = $2 WHERE id = $1", [id, customerId]);
      }
      if ("staffId" in input) {
        const staffId = nullableUuid(input.staffId, "staffId");
        if (staffId) await assertStaff(client, companyId, staffId);
        await client.query("UPDATE sale_invoices SET staff_id = $2 WHERE id = $1", [id, staffId]);
      }
      if ("docDate" in input) {
        await client.query("UPDATE sale_invoices SET doc_date = $2 WHERE id = $1", [id, isoDate(input.docDate, "docDate")]);
      }
      if ("saleType" in input) {
        const saleType = saleTypeOf(input.saleType);
        await client.query("UPDATE sale_invoices SET sale_type = $2 WHERE id = $1", [id, saleType]);
        if (!("taxMode" in input)) {
          await client.query("UPDATE sale_invoices SET tax_mode = $2 WHERE id = $1", [id, await defaultTaxMode(client, companyId, saleType)]);
        }
      }
      if ("taxMode" in input) {
        await client.query("UPDATE sale_invoices SET tax_mode = $2 WHERE id = $1", [id, taxModeOf(input.taxMode)]);
      }
      if ("note" in input) {
        await client.query("UPDATE sale_invoices SET note = $2 WHERE id = $1", [id, text(input.note, "note")]);
      }
      if ("discountAmount" in input) {
        await client.query("UPDATE sale_invoices SET discount_amount = $2 WHERE id = $1", [id, money(input.discountAmount, "discountAmount", true)]);
      }
      if ("creditToApply" in input) {
        await client.query("UPDATE sale_invoices SET credit_to_apply = $2 WHERE id = $1", [id, money(input.creditToApply, "creditToApply", true)]);
      }
      if ("lines" in input) {
        await client.query("DELETE FROM sale_lines WHERE sale_invoice_id = $1", [id]);
        const invoice = await client.query<{ doc_date: Date | string }>("SELECT doc_date FROM sale_invoices WHERE id = $1", [id]);
        await insertLines(client, companyId, id, day(invoice.rows[0].doc_date), lineInputs(input.lines));
        await seriesOf(client, companyId, id);
      }
      if ("receipts" in input) {
        await client.query("DELETE FROM receipts WHERE sale_invoice_id = $1 AND status = 'draft'", [id]);
        const invoice = await client.query<{ doc_date: Date | string }>("SELECT doc_date FROM sale_invoices WHERE id = $1", [id]);
        await insertReceipts(client, companyId, id, userId, day(invoice.rows[0].doc_date), receiptInputs(input.receipts));
      }
      const touched = saleFields.some((key) => key in input);
      if (!touched) throw new BadRequestException("No fields to update");
      await recalculate(client, id);
      await assertWithinMrp(client, id);
      await client.query("UPDATE sale_invoices SET updated_at = now() WHERE id = $1", [id]);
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
      await client.query("DELETE FROM sale_invoices WHERE id = $1", [id]);
      await client.query("COMMIT");
      return { id };
    } catch (error) {
      await client.query("ROLLBACK");
      throw mapError(error);
    } finally {
      client.release();
    }
  }

  async post(userId: string, companyId: string, id: string): Promise<SaleInvoice> {
    await this.membership.requireOwner(userId, companyId);
    const client = await this.database.pool.connect();
    try {
      await client.query("BEGIN");
      const header = await lockDraft(client, companyId, id);
      await assertCustomer(client, companyId, header.customer_id);
      if (header.staff_id) await assertStaff(client, companyId, header.staff_id);
      const lines = await client.query<{ lot_id: string | null; type: string; is_active: boolean }>(
        `SELECT l.lot_id, p.type, p.is_active
         FROM sale_lines l JOIN products p ON p.id = l.product_id
         WHERE l.sale_invoice_id = $1`,
        [id],
      );
      if (lines.rows.length === 0) throw new BadRequestException("Sale invoice needs a line");
      const docType = await seriesOf(client, companyId, id);
      for (const line of lines.rows) {
        if (!line.is_active) throw new BadRequestException("sale lines must be active products");
        if (line.type === "physical" && !line.lot_id) throw new BadRequestException("lot is required");
        if (line.type === "service" && line.lot_id) throw new BadRequestException("a service has no lot");
      }
      const expired = await client.query(
        `SELECT 1
         FROM sale_lines l
         JOIN stock_lots sl ON sl.id = l.lot_id
         JOIN sale_invoices i ON i.id = l.sale_invoice_id
         WHERE l.sale_invoice_id = $1 AND sl.expiry_date < i.doc_date
         LIMIT 1`,
        [id],
      );
      if (expired.rows.length > 0) throw new BadRequestException("a lot on this invoice has expired");
      await recalculate(client, id);
      const due = await client.query<{ over: boolean; credit: string; customer_id: string }>(
        `SELECT
           (credit_to_apply + COALESCE((SELECT SUM(amount) FROM receipts WHERE sale_invoice_id = i.id), 0)) > grand_total AS over,
           credit_to_apply::text AS credit, customer_id
         FROM sale_invoices i WHERE id = $1`,
        [id],
      );
      if (due.rows[0].over) throw new BadRequestException("receipt exceeds the invoice due");
      if (Number(due.rows[0].credit) > 0) {
        await client.query(
          `SELECT id FROM sale_invoices
           WHERE company_id = $1 AND customer_id = $2 AND status = 'posted'
           ORDER BY id
           FOR UPDATE`,
          [companyId, due.rows[0].customer_id],
        );
        const available = await unappliedCredit(client, companyId, due.rows[0].customer_id);
        if (Number(due.rows[0].credit) > available) throw new BadRequestException("customer credit is not available");
        const sameDay = await cashSameDayCredit(client, companyId, due.rows[0].customer_id, day(header.doc_date));
        if (sameDay !== null && Number(due.rows[0].credit) > sameDay) {
          throw new BadRequestException("a cash sale can only use credit from a credit note dated the same day");
        }
      }
      await moveStock(client, companyId, id, day(header.doc_date));
      await assertWithinMrp(client, id);
      const receipts = await client.query<{ id: string; doc_date: Date | string }>(
        `SELECT id, doc_date FROM receipts WHERE sale_invoice_id = $1 AND status = 'draft' ORDER BY created_at, id`,
        [id],
      );
      const byYear = new Map<string, string[]>();
      for (const receipt of receipts.rows) {
        const fy = financialYear(day(receipt.doc_date));
        byYear.set(fy, [...(byYear.get(fy) ?? []), receipt.id]);
      }
      for (const [fy, ids] of byYear) {
        const numbers = await takeNumbers(client, companyId, "receipt", fy, ids.length);
        for (const [index, receiptId] of ids.entries()) {
          await client.query(
            `UPDATE receipts SET status = 'posted', doc_no = $2, fy = $3, posted_by = $4, posted_at = now() WHERE id = $1`,
            [receiptId, numbers[index], fy, userId],
          );
        }
      }
      if (Number(due.rows[0].credit) > 0) {
        await client.query("INSERT INTO sale_credit_applications (sale_invoice_id, amount) VALUES ($1, $2)", [id, due.rows[0].credit]);
      }
      const fy = financialYear(day(header.doc_date));
      const [docNo] = await takeNumbers(client, companyId, docType, fy, 1);
      await client.query(
        `UPDATE sale_invoices i
         SET status = 'posted', doc_no = $2, fy = $3,
           supply_type = CASE
             WHEN cu.state_code IS NULL OR trim(cu.state_code) = trim(co.state_code) THEN 'intra'
             ELSE 'inter'
           END,
           customer_name = cu.name, customer_gstin = cu.gstin, customer_address = cu.address,
           customer_state_code = cu.state_code, customer_state_name = cu.state_name,
           company_legal_name = co.legal_name, company_address = co.address,
           company_state_code = co.state_code, company_gstin = co.gstin,
           staff_name = (SELECT s.name FROM staff s WHERE s.id = i.staff_id),
           posted_by = $4, posted_at = now(), updated_at = now()
         FROM customers cu, company co
         WHERE i.id = $1 AND cu.id = i.customer_id AND co.id = i.company_id`,
        [id, docNo, fy, userId],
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

  private async hydrate(companyId: string, id: string): Promise<SaleInvoice> {
    if (!isUuid(id)) throw new BadRequestException("Invalid sale invoice id");
    const header = await this.database.pool.query(
      `SELECT i.*, c.name AS live_customer_name, s.name AS live_staff_name
       FROM sale_invoices i
       JOIN customers c ON c.id = i.customer_id
       LEFT JOIN staff s ON s.id = i.staff_id
       WHERE i.id = $1 AND i.company_id = $2`,
      [id, companyId],
    );
    if (!header.rows[0]) throw new NotFoundException("Sale invoice not found");
    const row = header.rows[0];
    const lines = await this.database.pool.query(
      `SELECT l.*, sl.batch_no, sl.expiry_date, round(sl.mrp * l.factor, 2) AS mrp
       FROM sale_lines l
       LEFT JOIN stock_lots sl ON sl.id = l.lot_id
       WHERE l.sale_invoice_id = $1
       ORDER BY l.sort_order, l.id`,
      [id],
    );
    const receipts = await this.database.pool.query(
      "SELECT * FROM receipts WHERE sale_invoice_id = $1 ORDER BY created_at, id",
      [id],
    );
    return {
      id: row.id,
      customerId: row.customer_id,
      customerName: row.customer_name ?? row.live_customer_name,
      staffId: row.staff_id ?? null,
      staffName: row.staff_name ?? row.live_staff_name ?? null,
      status: row.status,
      docNo: row.doc_no,
      docDate: day(row.doc_date),
      fy: row.fy,
      saleType: row.sale_type,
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
      receipts: receipts.rows.map(toReceipt),
    };
  }
}

async function insertLines(client: PoolClient, companyId: string, invoiceId: string, docDate: string, lines: RequestLine[]): Promise<void> {
  const reserved = new Map<string, number>();
  let sortOrder = 0;
  for (const line of lines) {
    const product = await client.query<{
      type: "physical" | "service";
      hsn: string;
      gst_percent: string;
      track_batch: boolean;
      unit_id: string;
      factor: string;
      base_unit_id: string | null;
    }>(
      `SELECT p.type, p.hsn, p.gst_percent::text, p.track_batch, p.unit_id, u.factor::text, u.base_unit_id
       FROM products p
       JOIN units u ON u.id = $3 AND u.company_id = p.company_id
       WHERE p.id = $2 AND p.company_id = $1 AND p.is_active`,
      [companyId, line.productId, line.unitId],
    );
    const row = product.rows[0];
    if (!row) throw new BadRequestException("line needs an active product and a unit of this shop");
    if (row.base_unit_id === null ? row.unit_id !== line.unitId : row.base_unit_id !== row.unit_id) {
      throw new BadRequestException("unit does not belong to the product base unit");
    }
    const factorMilli = milli(row.factor);
    const need = Math.round(line.qty * factorMilli);
    if (need <= 0) throw new BadRequestException("quantity is too small to move stock");
    const slices = await slicesFor(client, companyId, docDate, line, row, need, factorMilli, reserved);
    const discounts = splitDiscount(paise(line.discountAmount), slices.map((slice) => milli(slice.qty)));
    for (const [index, slice] of slices.entries()) {
      const inserted = await client.query(
        `INSERT INTO sale_lines (
           sale_invoice_id, product_id, lot_id, unit_id, unit_name, factor, qty, base_qty,
           rate, discount_amount, hsn, gst_percent, product_name, sku, sort_order
         )
         SELECT $1, p.id, $3, u.id, u.name, u.factor, $4, round($4 * u.factor, 3), $5, $6, $7, $8, p.name, p.sku, $9
         FROM products p
         JOIN units u ON u.id = $2 AND u.company_id = p.company_id
         WHERE p.id = $10 AND p.company_id = $11
         RETURNING id`,
        [invoiceId, line.unitId, slice.lotId, slice.qty, moneyText(line.rate), discounts[index], slice.hsn, slice.gstPercent, sortOrder, line.productId, companyId],
      );
      if (!inserted.rows[0]) throw new BadRequestException("line needs an active product and a unit of this shop");
      sortOrder += 1;
    }
  }
}

async function slicesFor(
  client: PoolClient,
  companyId: string,
  docDate: string,
  line: RequestLine,
  product: { type: string; hsn: string; gst_percent: string; track_batch: boolean },
  need: number,
  factorMilli: number,
  reserved: Map<string, number>,
): Promise<Slice[]> {
  const gst = line.gstPercent ?? Number(product.gst_percent);
  if (product.type === "service") {
    if (line.lotId) throw new BadRequestException("a service has no lot");
    return [{ lotId: null, hsn: product.hsn, gstPercent: gst, qty: qtyText(line.qty), discount: "0.00" }];
  }
  if (product.track_batch) {
    if (!line.lotId) throw new BadRequestException("lot is required when the product tracks batches");
    const lot = await loadLot(client, companyId, line.productId, line.lotId, docDate);
    if (lot.expired) throw new BadRequestException("this lot has expired");
    const free = milli(lot.qty_on_hand) - (reserved.get(lot.id) ?? 0);
    if (need > free) throw new BadRequestException("not enough stock");
    const qty = qtyFromBase(need, factorMilli);
    if (qty === null) throw new BadRequestException("quantity does not match the unit");
    reserved.set(lot.id, (reserved.get(lot.id) ?? 0) + need);
    return [{ lotId: lot.id, hsn: lot.hsn, gstPercent: line.gstPercent ?? Number(lot.gst_percent), qty, discount: "0.00" }];
  }
  if (line.lotId) throw new BadRequestException("this product allocates a lot automatically");
  const lots = await client.query<{ id: string; qty_on_hand: string; hsn: string; gst_percent: string }>(
    `SELECT id, qty_on_hand::text, hsn, gst_percent::text
     FROM stock_lots
     WHERE company_id = $1 AND product_id = $2 AND qty_on_hand > 0
       AND (expiry_date IS NULL OR expiry_date >= $3)
     ORDER BY expiry_date ASC NULLS LAST, created_at ASC, id ASC`,
    [companyId, line.productId, docDate],
  );
  const step = factorMilli / gcd(1000, factorMilli);
  const slices: Slice[] = [];
  let left = need;
  for (const lot of lots.rows) {
    if (left <= 0) break;
    const free = milli(lot.qty_on_hand) - (reserved.get(lot.id) ?? 0);
    const take = Math.floor(Math.min(free, left) / step) * step;
    if (take <= 0) continue;
    const qty = qtyFromBase(take, factorMilli);
    if (qty === null) continue;
    slices.push({
      lotId: lot.id,
      hsn: lot.hsn,
      gstPercent: line.gstPercent ?? Number(lot.gst_percent),
      qty,
      discount: "0.00",
    });
    reserved.set(lot.id, (reserved.get(lot.id) ?? 0) + take);
    left -= take;
  }
  if (left > 0 || slices.length === 0) throw new BadRequestException("not enough stock");
  return slices;
}

async function loadLot(
  client: PoolClient,
  companyId: string,
  productId: string,
  lotId: string,
  docDate: string,
): Promise<{ id: string; qty_on_hand: string; hsn: string; gst_percent: string; expired: boolean }> {
  const result = await client.query<{ id: string; qty_on_hand: string; hsn: string; gst_percent: string; expired: boolean }>(
    `SELECT id, qty_on_hand::text, hsn, gst_percent::text, COALESCE(expiry_date < $4, false) AS expired
     FROM stock_lots
     WHERE id = $1 AND company_id = $2 AND product_id = $3`,
    [lotId, companyId, productId, docDate],
  );
  if (!result.rows[0]) throw new BadRequestException("lot must belong to this product");
  return result.rows[0];
}

async function moveStock(client: PoolClient, companyId: string, invoiceId: string, docDate: string): Promise<void> {
  const lots = await client.query<{ lot_id: string }>(
    "SELECT DISTINCT lot_id FROM sale_lines WHERE sale_invoice_id = $1 AND lot_id IS NOT NULL",
    [invoiceId],
  );
  if (lots.rows.length === 0) return;
  await client.query(
    "SELECT id FROM stock_lots WHERE id = ANY($1::uuid[]) ORDER BY id FOR UPDATE",
    [lots.rows.map((row) => row.lot_id)],
  );
  const short = await shortLots(client, invoiceId);
  if (short.length > 0) {
    await repick(client, companyId, invoiceId, docDate, short);
    if ((await shortLots(client, invoiceId)).length > 0) throw new BadRequestException("not enough stock");
  }
  await client.query(
    `UPDATE stock_lots sl
     SET qty_on_hand = sl.qty_on_hand - s.need
     FROM (
       SELECT lot_id, SUM(base_qty) AS need
       FROM sale_lines
       WHERE sale_invoice_id = $1 AND lot_id IS NOT NULL
       GROUP BY lot_id
     ) s
     WHERE sl.id = s.lot_id`,
    [invoiceId],
  );
}

async function shortLots(client: PoolClient, invoiceId: string): Promise<string[]> {
  const short = await client.query<{ id: string }>(
    `SELECT sl.id
     FROM sale_lines l
     JOIN stock_lots sl ON sl.id = l.lot_id
     WHERE l.sale_invoice_id = $1
     GROUP BY sl.id
     HAVING SUM(l.base_qty) > sl.qty_on_hand`,
    [invoiceId],
  );
  return short.rows.map((row) => row.id);
}

const RESAVE =
  "stock on a lot picked for this draft has changed and the other lots would change the GST or the total; save the draft again to re-pick lots and check the total";
const MRP_RESAVE =
  "stock on a lot picked for this draft has changed and the remaining lots have a lower MRP than this line's selling price; review the rate and save the draft again";

// Another post used up a lot this draft picked. Lines of products that do not track batches move the
// missing quantity to other lots, but only when the invoice stays the same: each moved part keeps its
// HSN and GST %, and the totals must not change.
async function repick(client: PoolClient, companyId: string, invoiceId: string, docDate: string, shortLotIds: string[]): Promise<void> {
  const rows = await client.query<{
    id: string;
    product_id: string;
    lot_id: string;
    base_qty: string;
    factor: string;
    discount_amount: string;
    line_total: string;
    hsn: string;
    gst_percent: string;
    track_batch: boolean;
  }>(
    `SELECT l.id, l.product_id, l.lot_id, l.base_qty::text, l.factor::text, l.discount_amount::text, l.line_total::text,
       l.hsn, l.gst_percent::text, p.track_batch
     FROM sale_lines l JOIN products p ON p.id = l.product_id
     WHERE l.sale_invoice_id = $1 AND l.lot_id = ANY($2::uuid[])
     ORDER BY l.sort_order DESC, l.id DESC`,
    [invoiceId, shortLotIds],
  );
  if (rows.rows.some((row) => row.track_batch)) throw new BadRequestException("not enough stock");

  const productIds = [...new Set(rows.rows.map((row) => row.product_id))];
  const candidates = await client.query<{
    id: string;
    product_id: string;
    qty_on_hand: string;
    hsn: string;
    gst_percent: string;
    mrp: string | null;
    expiry_date: Date | null;
    created_at: Date;
  }>(
    `SELECT id, product_id, qty_on_hand::text, hsn, gst_percent::text, mrp::text, expiry_date, created_at
     FROM stock_lots
     WHERE company_id = $1 AND product_id = ANY($2::uuid[]) AND qty_on_hand > 0
       AND (expiry_date IS NULL OR expiry_date >= $3)
     ORDER BY id
     FOR UPDATE`,
    [companyId, productIds, docDate],
  );
  const used = await client.query<{ lot_id: string; product_id: string; used: string }>(
    `SELECT lot_id, product_id, SUM(base_qty)::text AS used FROM sale_lines
     WHERE sale_invoice_id = $1 AND product_id = ANY($2::uuid[]) AND lot_id IS NOT NULL
     GROUP BY lot_id, product_id`,
    [invoiceId, productIds],
  );
  const usedOn = new Map(used.rows.map((row) => [row.lot_id, milli(row.used)]));
  for (const productId of productIds) {
    const need = used.rows.filter((row) => row.product_id === productId).reduce((sum, row) => sum + milli(row.used), 0);
    const stock = candidates.rows.filter((lot) => lot.product_id === productId).reduce((sum, lot) => sum + milli(lot.qty_on_hand), 0);
    if (need > stock) throw new BadRequestException("not enough stock");
  }

  const order = [...candidates.rows].sort(
    (a, b) =>
      (a.expiry_date?.getTime() ?? Infinity) - (b.expiry_date?.getTime() ?? Infinity) ||
      a.created_at.getTime() - b.created_at.getTime() ||
      a.id.localeCompare(b.id),
  );
  const free = new Map(candidates.rows.map((lot) => [lot.id, milli(lot.qty_on_hand) - (usedOn.get(lot.id) ?? 0)]));
  const excess = new Map<string, number>();
  for (const lotId of shortLotIds) {
    const onHand = await client.query<{ qty_on_hand: string }>("SELECT qty_on_hand::text FROM stock_lots WHERE id = $1", [lotId]);
    excess.set(lotId, (usedOn.get(lotId) ?? 0) - milli(onHand.rows[0].qty_on_hand));
  }

  const before = await totals(client, invoiceId);
  for (const row of rows.rows) {
    const left = excess.get(row.lot_id) ?? 0;
    if (left <= 0) continue;
    const factorMilli = milli(row.factor);
    const step = factorMilli / gcd(1000, factorMilli);
    const base = milli(row.base_qty);
    const move = Math.min(base, Math.ceil(left / step) * step);
    const parts: { lotId: string; base: number }[] = [];
    let missing = move;
    let belowMrp = false;
    for (const lot of order) {
      if (missing <= 0) break;
      if (lot.product_id !== row.product_id || lot.id === row.lot_id) continue;
      if (lot.hsn !== row.hsn || Number(lot.gst_percent) !== Number(row.gst_percent)) continue;
      const take = Math.floor(Math.min(free.get(lot.id) ?? 0, missing) / step) * step;
      if (take <= 0) continue;
      if (lot.mrp !== null && Math.round((paise(Number(row.line_total)) * take) / base) > Math.round((take * Number(lot.mrp)) / 10)) {
        belowMrp = true;
        continue;
      }
      parts.push({ lotId: lot.id, base: take });
      free.set(lot.id, (free.get(lot.id) ?? 0) - take);
      missing -= take;
    }
    if (missing > 0 && belowMrp) throw new ConflictException(MRP_RESAVE);
    if (missing > 0) throw new BadRequestException(RESAVE);
    excess.set(row.lot_id, left - move);

    if (base - move > 0) parts.unshift({ lotId: row.lot_id, base: base - move });
    const discounts = splitDiscount(paise(Number(row.discount_amount)), parts.map((part) => part.base));
    for (const [index, part] of parts.entries()) {
      const qty = qtyFromBase(part.base, factorMilli);
      if (qty === null) throw new BadRequestException(RESAVE);
      if (index === 0) {
        await client.query(
          "UPDATE sale_lines SET lot_id = $2, qty = $3, base_qty = round($3 * factor, 3), discount_amount = $4 WHERE id = $1",
          [row.id, part.lotId, qty, discounts[index]],
        );
      } else {
        await client.query(
          `INSERT INTO sale_lines (
             sale_invoice_id, product_id, lot_id, unit_id, unit_name, factor, qty, base_qty,
             rate, discount_amount, hsn, gst_percent, product_name, sku, sort_order
           )
           SELECT sale_invoice_id, product_id, $2, unit_id, unit_name, factor, $3, round($3 * factor, 3),
             rate, $4, hsn, gst_percent, product_name, sku, sort_order
           FROM sale_lines WHERE id = $1`,
          [row.id, part.lotId, qty, discounts[index]],
        );
      }
    }
  }
  await recalculate(client, invoiceId);
  const after = await totals(client, invoiceId);
  if (JSON.stringify(before) !== JSON.stringify(after)) throw new BadRequestException(RESAVE);
}

async function totals(client: PoolClient, invoiceId: string): Promise<Record<string, string>> {
  const result = await client.query<Record<string, string>>(
    `SELECT taxable_total::text, cgst_total::text, sgst_total::text, igst_total::text, round_off::text, grand_total::text
     FROM sale_invoices WHERE id = $1`,
    [invoiceId],
  );
  return result.rows[0];
}

async function recalculate(client: PoolClient, invoiceId: string): Promise<void> {
  await taxLines(
    client,
    {
      header: "sale_invoices",
      lines: "sale_lines",
      foreignKey: "sale_invoice_id",
      context: `
        SELECT i.tax_mode, i.discount_amount AS bill_discount,
          CASE WHEN c.state_code IS NULL OR trim(c.state_code) = trim(co.state_code) THEN true ELSE false END AS intra
        FROM sale_invoices i
        JOIN customers c ON c.id = i.customer_id
        JOIN company co ON co.id = i.company_id
        WHERE i.id = $1`,
    },
    invoiceId,
  );
}

// MRP is GST-inclusive and stored per base unit on the lot, so the cap is on the line total
// after both discounts and tax, for the base quantity taken from that lot.
async function assertWithinMrp(client: PoolClient, invoiceId: string): Promise<void> {
  const result = await client.query<{ sort_order: number; product_name: string; line_total: string; cap: string; mrp: string }>(
    `SELECT l.sort_order, l.product_name, l.line_total::text, round(l.base_qty * sl.mrp, 2)::text AS cap,
       round(sl.mrp * l.factor, 2)::text AS mrp
     FROM sale_lines l JOIN stock_lots sl ON sl.id = l.lot_id
     WHERE l.sale_invoice_id = $1 AND sl.mrp IS NOT NULL AND l.line_total > round(l.base_qty * sl.mrp, 2)
     ORDER BY l.sort_order, l.id
     LIMIT 1`,
    [invoiceId],
  );
  const line = result.rows[0];
  if (line) {
    throw new BadRequestException(
      `Line ${line.sort_order + 1} (${line.product_name}): selling total including GST (${line.line_total}) exceeds MRP cap (${line.cap}, MRP ${line.mrp}/unit)`,
    );
  }
}

async function unappliedCredit(client: PoolClient, companyId: string, customerId: string): Promise<number> {
  const result = await client.query<{ available: string }>(
    `SELECT (
       COALESCE((
         SELECT SUM(GREATEST(0,
           COALESCE((SELECT SUM(amount) FROM receipts r WHERE r.sale_invoice_id = i.id AND r.status = 'posted'), 0)
           + COALESCE((SELECT SUM(grand_total) FROM credit_notes n WHERE n.sale_invoice_id = i.id AND n.status = 'posted'), 0)
           + COALESCE((SELECT SUM(amount) FROM sale_credit_applications own WHERE own.sale_invoice_id = i.id), 0)
           - i.grand_total
         ))
         FROM sale_invoices i
         WHERE i.company_id = $1 AND i.customer_id = $2 AND i.status = 'posted'
       ), 0)
       - COALESCE((
         SELECT SUM(a.amount)
         FROM sale_credit_applications a
         JOIN sale_invoices i ON i.id = a.sale_invoice_id
         WHERE i.company_id = $1 AND i.customer_id = $2
       ), 0)
     )::text AS available`,
    [companyId, customerId],
  );
  return Number(result.rows[0].available);
}

async function cashSameDayCredit(client: PoolClient, companyId: string, customerId: string, docDate: string): Promise<number | null> {
  const result = await client.query<{ is_cash: boolean; available: string }>(
    `SELECT c.is_cash, (
       COALESCE((
         SELECT SUM(n.grand_total) FROM credit_notes n
         WHERE n.company_id = $1 AND n.customer_id = $2 AND n.status = 'posted' AND n.doc_date = $3
       ), 0)
       - COALESCE((
         SELECT SUM(a.amount) FROM sale_credit_applications a
         JOIN sale_invoices i ON i.id = a.sale_invoice_id
         WHERE i.company_id = $1 AND i.customer_id = $2 AND i.doc_date = $3
       ), 0)
     )::text AS available
     FROM customers c WHERE c.id = $2 AND c.company_id = $1`,
    [companyId, customerId, docDate],
  );
  if (!result.rows[0]?.is_cash) return null;
  return Number(result.rows[0].available);
}

async function insertReceipts(client: PoolClient, companyId: string, invoiceId: string, userId: string, invoiceDate: string, receipts: ReceiptInput[]): Promise<void> {
  for (const receipt of receipts) {
    await client.query(
      `INSERT INTO receipts (company_id, sale_invoice_id, doc_date, mode, amount, note, created_by, reference_no, upi_id, card_last4, card_network)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
      [companyId, invoiceId, receipt.docDate ?? invoiceDate, receipt.mode, receipt.amount, receipt.note, userId, ...detailValues(receipt)],
    );
  }
}

// With separate service series on, an all-service invoice is numbered in its own series and goods and
// services cannot share an invoice. Checked on draft save and again at post, since the setting can change in between.
async function seriesOf(client: PoolClient, companyId: string, invoiceId: string): Promise<DocType> {
  const result = await client.query<{ separate: boolean; physical: boolean; service: boolean }>(
    `SELECT co.separate_service_series AS separate,
       EXISTS (SELECT 1 FROM sale_lines l JOIN products p ON p.id = l.product_id WHERE l.sale_invoice_id = $2 AND p.type = 'physical') AS physical,
       EXISTS (SELECT 1 FROM sale_lines l JOIN products p ON p.id = l.product_id WHERE l.sale_invoice_id = $2 AND p.type = 'service') AS service
     FROM company co WHERE co.id = $1`,
    [companyId, invoiceId],
  );
  const { separate, physical, service } = result.rows[0];
  if (!separate) return "sale_invoice";
  if (physical && service) {
    throw new BadRequestException("separate service series is on; put physical products and services on separate invoices");
  }
  return service ? "service_sale_invoice" : "sale_invoice";
}

async function assertCustomer(client: PoolClient, companyId: string, customerId: string): Promise<void> {
  const result = await client.query<{ is_active: boolean }>(
    "SELECT is_active FROM customers WHERE id = $1 AND company_id = $2",
    [customerId, companyId],
  );
  if (!result.rows[0] || !result.rows[0].is_active) throw new BadRequestException("customer must be an active customer of this shop");
}

async function defaultTaxMode(client: PoolClient, companyId: string, saleType: "retail" | "wholesale"): Promise<"inclusive" | "exclusive"> {
  const result = await client.query<{ retail_tax_mode: "inclusive" | "exclusive"; wholesale_tax_mode: "inclusive" | "exclusive" }>(
    "SELECT retail_tax_mode, wholesale_tax_mode FROM company WHERE id = $1",
    [companyId],
  );
  return saleType === "wholesale" ? result.rows[0].wholesale_tax_mode : result.rows[0].retail_tax_mode;
}

async function assertStaff(client: PoolClient, companyId: string, staffId: string): Promise<void> {
  const result = await client.query<{ is_active: boolean }>("SELECT is_active FROM staff WHERE id = $1 AND company_id = $2", [staffId, companyId]);
  if (!result.rows[0]) throw new BadRequestException("staff must be a staff member of this shop");
  if (!result.rows[0].is_active) throw new BadRequestException("staff member is inactive; pick another or clear the staff");
}

async function lockDraft(
  client: PoolClient,
  companyId: string,
  id: string,
): Promise<{ id: string; customer_id: string; staff_id: string | null; doc_date: Date | string }> {
  if (!isUuid(id)) throw new BadRequestException("Invalid sale invoice id");
  const result = await client.query<{ id: string; customer_id: string; staff_id: string | null; doc_date: Date | string; status: string }>(
    "SELECT id, customer_id, staff_id, doc_date, status FROM sale_invoices WHERE id = $1 AND company_id = $2 FOR UPDATE",
    [id, companyId],
  );
  if (!result.rows[0]) throw new NotFoundException("Sale invoice not found");
  if (result.rows[0].status !== "draft") throw new BadRequestException("posted sale invoice cannot be changed");
  return result.rows[0];
}

function splitDiscount(totalPaise: number, qtyMilli: number[]): string[] {
  const qtySum = qtyMilli.reduce((sum, qty) => sum + qty, 0);
  const shares: number[] = [];
  let used = 0;
  for (let index = 0; index < qtyMilli.length - 1; index += 1) {
    const share = Math.round((totalPaise * qtyMilli[index]) / qtySum);
    shares.push(share);
    used += share;
  }
  shares.push(totalPaise - used);
  return shares.map((share) => (share / 100).toFixed(2));
}

function qtyFromBase(baseMilli: number, factorMilli: number): string | null {
  if ((baseMilli * 1000) % factorMilli !== 0) return null;
  return ((baseMilli * 1000) / factorMilli / 1000).toFixed(3);
}

function gcd(left: number, right: number): number {
  let a = left;
  let b = right;
  while (b !== 0) {
    const next = a % b;
    a = b;
    b = next;
  }
  return a;
}

function milli(value: number | string): number {
  return Math.round(Number(value) * 1000);
}

function paise(value: number): number {
  return Math.round(value * 100);
}

function qtyText(value: number): string {
  return value.toFixed(3);
}

function moneyText(value: number): string {
  return value.toFixed(2);
}

function toLine(row: Record<string, unknown>): SaleLine {
  return {
    id: String(row.id),
    productId: String(row.product_id),
    productName: String(row.product_name),
    sku: String(row.sku),
    lotId: (row.lot_id as string | null) ?? null,
    batchNo: (row.batch_no as string | null) ?? null,
    expiryDate: row.expiry_date ? day(row.expiry_date as Date | string) : null,
    unitName: String(row.unit_name),
    factor: Number(row.factor),
    qty: Number(row.qty),
    baseQty: Number(row.base_qty),
    rate: Number(row.rate),
    discountAmount: Number(row.discount_amount),
    billDiscountShare: Number(row.bill_discount_share),
    mrp: row.mrp === null || row.mrp === undefined ? null : Number(row.mrp),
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

function toReceipt(row: Record<string, unknown>): SaleReceipt {
  return {
    id: String(row.id),
    status: row.status as SaleReceipt["status"],
    docNo: (row.doc_no as string | null) ?? null,
    docDate: day(row.doc_date as Date | string),
    mode: row.mode as SaleReceipt["mode"],
    amount: Number(row.amount),
    note: String(row.note),
    ...detailsOf(row),
  };
}

function lineInputs(value: unknown): RequestLine[] {
  if (!Array.isArray(value)) throw new BadRequestException("lines must be a list");
  return value.map((entry, index) => {
    const line = knownFields(objectBody(entry), ["productId", "unitId", "qty", "rate", "discountAmount", "gstPercent", "lotId"], `lines[${index}]`);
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
      gstPercent: "gstPercent" in line ? gst(line.gstPercent) : null,
      lotId: "lotId" in line && line.lotId !== null && line.lotId !== "" ? uuidField(line.lotId, "lotId") : null,
    };
  });
}

function receiptInputs(value: unknown): ReceiptInput[] {
  if (!Array.isArray(value)) throw new BadRequestException("receipts must be a list");
  return value.map((entry, index) => {
    const receipt = knownFields(objectBody(entry), ["mode", "amount", "docDate", "note", ...PAYMENT_DETAIL_FIELDS], `receipts[${index}]`);
    const mode = modeOf(receipt.mode);
    return {
      docDate: "docDate" in receipt && receipt.docDate !== null && receipt.docDate !== "" ? isoDate(receipt.docDate, "docDate") : null,
      mode,
      amount: money(receipt.amount, "amount", false),
      note: "note" in receipt ? text(receipt.note, "note") : "",
      ...parsePaymentDetails(receipt, mode),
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

function uuidField(value: unknown, field: string): string {
  if (typeof value !== "string" || !isUuid(value)) throw new BadRequestException(`${field} must be an id`);
  return value;
}

function nullableUuid(value: unknown, field: string): string | null {
  return value === null ? null : uuidField(value, field);
}

function saleTypeOf(value: unknown): "retail" | "wholesale" {
  if (value !== "retail" && value !== "wholesale") throw new BadRequestException("saleType must be retail or wholesale");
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
  if (error instanceof BadRequestException || error instanceof NotFoundException || error instanceof ConflictException) return error;
  if (!error || typeof error !== "object" || !("code" in error)) {
    return error instanceof Error ? error : new Error("Sale invoice save failed");
  }
  const pg = error as { code: string; message?: string };
  if (pg.code === "P0001" || pg.code === "23514" || pg.code === "23503" || pg.code === "23502") {
    return new BadRequestException(pg.message ?? "Invalid sale invoice");
  }
  return error instanceof Error ? error : new Error("Sale invoice save failed");
}
