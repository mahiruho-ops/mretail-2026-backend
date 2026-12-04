import { BadRequestException, Injectable, NotFoundException } from "@nestjs/common";
import type { PoolClient } from "pg";
import { knownFields } from "../common/body";
import { isUuid, MembershipService } from "../company/membership.service";
import { Database } from "../db/database";

const taxedSql = `
  WITH ctx AS (
    SELECT i.tax_mode,
      CASE WHEN i.supply_type = 'inter' THEN false ELSE true END AS intra
    FROM credit_notes n
    JOIN sale_invoices i ON i.id = n.sale_invoice_id
    WHERE n.id = $1
  ),
  gross AS (
    SELECT l.id, l.gst_percent, ctx.tax_mode, ctx.intra,
      CASE
        WHEN l.qty = 0 AND ctx.tax_mode = 'exclusive' THEN l.taxable_value
        WHEN l.qty = 0 THEN l.line_total
        ELSE round(l.qty * l.rate - l.discount_amount, 2)
      END AS gross
    FROM credit_note_lines l
    CROSS JOIN ctx
    WHERE l.credit_note_id = $1
  ),
  taxed AS (
    SELECT id, intra,
      CASE WHEN tax_mode = 'exclusive' THEN gross ELSE round(gross / (1 + gst_percent / 100), 2) END AS taxable,
      CASE WHEN tax_mode = 'exclusive' THEN round(gross * gst_percent / 100, 2)
           ELSE gross - round(gross / (1 + gst_percent / 100), 2) END AS tax
    FROM gross
  )
`;

type LineInput = {
  saleLineId: string;
  qty: number;
  amount: number | null;
};

export type CreditNoteLine = {
  id: string;
  saleLineId: string;
  productName: string;
  sku: string;
  unitName: string;
  factor: number;
  qty: number;
  baseQty: number;
  rate: number;
  discountAmount: number;
  hsn: string;
  gstPercent: number;
  taxableValue: number;
  cgstAmount: number;
  sgstAmount: number;
  igstAmount: number;
  lineTotal: number;
  sortOrder: number;
};

export type CreditNote = {
  id: string;
  saleInvoiceId: string;
  saleInvoiceDocNo: string | null;
  customerId: string;
  customerName: string;
  status: "draft" | "posted";
  docNo: string | null;
  docDate: string;
  fy: string | null;
  taxMode: "inclusive" | "exclusive";
  supplyType: "intra" | "inter" | null;
  note: string;
  taxableTotal: number;
  cgstTotal: number;
  sgstTotal: number;
  igstTotal: number;
  roundOff: number;
  grandTotal: number;
  lines: CreditNoteLine[];
};

@Injectable()
export class CreditNoteService {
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
    const where = ["n.company_id = $1"];
    if (input.status !== undefined && input.status !== "") {
      if (input.status !== "draft" && input.status !== "posted") throw new BadRequestException("status must be draft or posted");
      values.push(input.status);
      where.push(`n.status = $${values.length}`);
    }
    if (input.saleInvoiceId !== undefined && input.saleInvoiceId !== "") {
      values.push(uuidField(input.saleInvoiceId, "saleInvoiceId"));
      where.push(`n.sale_invoice_id = $${values.length}`);
    }
    const filter = where.join(" AND ");
    const count = await this.database.pool.query<{ total: string }>(
      `SELECT count(*)::text AS total FROM credit_notes n WHERE ${filter}`,
      values,
    );
    values.push(limit, offset);
    const result = await this.database.pool.query(
      `SELECT n.id, n.status, n.doc_no, n.doc_date, n.grand_total, n.sale_invoice_id, i.doc_no AS invoice_doc_no,
         COALESCE(n.customer_name, c.name) AS customer_name
       FROM credit_notes n
       JOIN sale_invoices i ON i.id = n.sale_invoice_id
       JOIN customers c ON c.id = n.customer_id
       WHERE ${filter}
       ORDER BY n.doc_date DESC, n.created_at DESC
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
        saleInvoiceId: row.sale_invoice_id as string,
        saleInvoiceDocNo: row.invoice_doc_no as string | null,
        customerName: row.customer_name as string,
      })),
      total: Number(count.rows[0].total),
      limit,
      offset,
    };
  }

  async get(userId: string, companyId: string, id: string): Promise<CreditNote> {
    await this.membership.requireMember(userId, companyId);
    return this.hydrate(companyId, id);
  }

  async create(userId: string, companyId: string, body: unknown): Promise<CreditNote> {
    await this.membership.requireOwner(userId, companyId);
    const input = knownFields(objectBody(body), ["saleInvoiceId", "docDate", "note", "lines"]);
    const saleInvoiceId = uuidField(input.saleInvoiceId, "saleInvoiceId");
    const docDate = isoDate(input.docDate, "docDate");
    const note = "note" in input ? text(input.note, "note") : "";
    const lines = "lines" in input ? lineInputs(input.lines) : [];
    const client = await this.database.pool.connect();
    try {
      await client.query("BEGIN");
      await lockPostedInvoice(client, companyId, saleInvoiceId);
      const inserted = await client.query<{ id: string }>(
        `INSERT INTO credit_notes (company_id, sale_invoice_id, customer_id, doc_date, note, created_by)
         SELECT $1, i.id, i.customer_id, $3, $4, $5
         FROM sale_invoices i
         WHERE i.id = $2 AND i.company_id = $1
         RETURNING id`,
        [companyId, saleInvoiceId, docDate, note, userId],
      );
      await insertLines(client, companyId, inserted.rows[0].id, saleInvoiceId, lines);
      await recalculate(client, inserted.rows[0].id);
      await client.query("COMMIT");
      return this.hydrate(companyId, inserted.rows[0].id);
    } catch (error) {
      await client.query("ROLLBACK");
      throw mapError(error);
    } finally {
      client.release();
    }
  }

  async update(userId: string, companyId: string, id: string, body: unknown): Promise<CreditNote> {
    await this.membership.requireOwner(userId, companyId);
    const input = knownFields(objectBody(body), ["docDate", "note", "lines"]);
    const client = await this.database.pool.connect();
    try {
      await client.query("BEGIN");
      const header = await lockDraft(client, companyId, id);
      if ("docDate" in input) await client.query("UPDATE credit_notes SET doc_date = $2 WHERE id = $1", [id, isoDate(input.docDate, "docDate")]);
      if ("note" in input) await client.query("UPDATE credit_notes SET note = $2 WHERE id = $1", [id, text(input.note, "note")]);
      if ("lines" in input) {
        await client.query("DELETE FROM credit_note_lines WHERE credit_note_id = $1", [id]);
        await insertLines(client, companyId, id, header.sale_invoice_id, lineInputs(input.lines));
      }
      if (!["docDate", "note", "lines"].some((key) => key in input)) throw new BadRequestException("No fields to update");
      await recalculate(client, id);
      await client.query("UPDATE credit_notes SET updated_at = now() WHERE id = $1", [id]);
      await client.query("COMMIT");
      return this.hydrate(companyId, id);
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
      await client.query("DELETE FROM credit_notes WHERE id = $1", [id]);
      await client.query("COMMIT");
      return { id };
    } catch (error) {
      await client.query("ROLLBACK");
      throw mapError(error);
    } finally {
      client.release();
    }
  }

  async post(userId: string, companyId: string, id: string): Promise<CreditNote> {
    await this.membership.requireOwner(userId, companyId);
    const client = await this.database.pool.connect();
    try {
      await client.query("BEGIN");
      const header = await lockDraft(client, companyId, id);
      await lockPostedInvoice(client, companyId, header.sale_invoice_id);
      const lines = await client.query("SELECT id FROM credit_note_lines WHERE credit_note_id = $1", [id]);
      if (lines.rows.length === 0) throw new BadRequestException("Credit note needs a line");
      await recalculate(client, id);
      const overQty = await client.query(
        `SELECT l.sale_line_id
         FROM credit_note_lines l
         JOIN sale_lines sl ON sl.id = l.sale_line_id
         WHERE l.credit_note_id = $1
         GROUP BY l.sale_line_id, sl.qty
         HAVING SUM(l.qty) + COALESCE((
           SELECT SUM(cl.qty)
           FROM credit_note_lines cl
           JOIN credit_notes c ON c.id = cl.credit_note_id
           WHERE cl.sale_line_id = l.sale_line_id AND c.status = 'posted'
         ), 0) > sl.qty`,
        [id],
      );
      if (overQty.rows.length > 0) throw new BadRequestException("returned qty exceeds the sale line");
      const lots = await client.query<{ lot_id: string }>(
        `SELECT DISTINCT s.lot_id
         FROM credit_note_lines l
         JOIN sale_lines s ON s.id = l.sale_line_id
         WHERE l.credit_note_id = $1 AND l.base_qty > 0 AND s.lot_id IS NOT NULL`,
        [id],
      );
      if (lots.rows.length > 0) {
        await client.query(
          "SELECT id FROM stock_lots WHERE id = ANY($1::uuid[]) ORDER BY id FOR UPDATE",
          [lots.rows.map((row) => row.lot_id)],
        );
        await client.query(
          `UPDATE stock_lots lot
           SET qty_on_hand = lot.qty_on_hand + s.need
           FROM (
             SELECT sl.lot_id, SUM(l.base_qty) AS need
             FROM credit_note_lines l
             JOIN sale_lines sl ON sl.id = l.sale_line_id
             WHERE l.credit_note_id = $1 AND l.base_qty > 0 AND sl.lot_id IS NOT NULL
             GROUP BY sl.lot_id
           ) s
           WHERE lot.id = s.lot_id`,
          [id],
        );
      }
      const fy = financialYear(day(header.doc_date));
      const [docNo] = await takeNumbers(client, companyId, "credit_note", "CN", fy, 1);
      await client.query(
        `UPDATE credit_notes n
         SET status = 'posted', doc_no = $2, fy = $3, supply_type = i.supply_type,
           customer_name = i.customer_name, customer_gstin = i.customer_gstin,
           customer_address = i.customer_address, customer_state_code = i.customer_state_code,
           customer_state_name = i.customer_state_name, company_legal_name = i.company_legal_name,
           company_address = i.company_address, company_state_code = i.company_state_code,
           company_gstin = i.company_gstin, posted_by = $4, posted_at = now(), updated_at = now()
         FROM sale_invoices i
         WHERE n.id = $1 AND i.id = n.sale_invoice_id`,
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

  private async hydrate(companyId: string, id: string): Promise<CreditNote> {
    if (!isUuid(id)) throw new BadRequestException("Invalid credit note id");
    const header = await this.database.pool.query(
      `SELECT n.*, i.doc_no AS invoice_doc_no, i.tax_mode, c.name AS live_customer_name
       FROM credit_notes n
       JOIN sale_invoices i ON i.id = n.sale_invoice_id
       JOIN customers c ON c.id = n.customer_id
       WHERE n.id = $1 AND n.company_id = $2`,
      [id, companyId],
    );
    if (!header.rows[0]) throw new NotFoundException("Credit note not found");
    const row = header.rows[0];
    const lines = await this.database.pool.query(
      "SELECT * FROM credit_note_lines WHERE credit_note_id = $1 ORDER BY sort_order, id",
      [id],
    );
    return {
      id: row.id,
      saleInvoiceId: row.sale_invoice_id,
      saleInvoiceDocNo: row.invoice_doc_no,
      customerId: row.customer_id,
      customerName: row.customer_name ?? row.live_customer_name,
      status: row.status,
      docNo: row.doc_no,
      docDate: day(row.doc_date),
      fy: row.fy,
      taxMode: row.tax_mode,
      supplyType: row.supply_type,
      note: row.note,
      taxableTotal: Number(row.taxable_total),
      cgstTotal: Number(row.cgst_total),
      sgstTotal: Number(row.sgst_total),
      igstTotal: Number(row.igst_total),
      roundOff: Number(row.round_off),
      grandTotal: Number(row.grand_total),
      lines: lines.rows.map(toLine),
    };
  }
}

async function recalculate(client: PoolClient, noteId: string): Promise<void> {
  const preview = await client.query<{ taxable: string; qty: string }>(
    `SELECT t.taxable::text AS taxable, l.qty::text AS qty
     FROM (${taxedSql} SELECT * FROM taxed) t
     JOIN credit_note_lines l ON l.id = t.id`,
    [noteId],
  );
  if (preview.rows.some((row) => Number(row.qty) === 0 && Number(row.taxable) <= 0)) {
    throw new BadRequestException("a price cut must reverse a taxable amount");
  }
  await client.query(
    `UPDATE credit_note_lines l
     SET taxable_value = t.taxable,
       cgst_amount = CASE WHEN t.intra THEN round(t.tax / 2, 2) ELSE 0 END,
       sgst_amount = CASE WHEN t.intra THEN t.tax - round(t.tax / 2, 2) ELSE 0 END,
       igst_amount = CASE WHEN t.intra THEN 0 ELSE t.tax END,
       line_total = t.taxable + t.tax
     FROM (${taxedSql} SELECT * FROM taxed) t
     WHERE l.id = t.id`,
    [noteId],
  );
  await client.query(
    `UPDATE credit_notes n
     SET taxable_total = t.taxable, cgst_total = t.cgst, sgst_total = t.sgst, igst_total = t.igst,
       round_off = round(t.line_total, 0) - t.line_total, grand_total = round(t.line_total, 0)
     FROM (
       SELECT COALESCE(SUM(taxable_value), 0) AS taxable, COALESCE(SUM(cgst_amount), 0) AS cgst,
         COALESCE(SUM(sgst_amount), 0) AS sgst, COALESCE(SUM(igst_amount), 0) AS igst,
         COALESCE(SUM(line_total), 0) AS line_total
       FROM credit_note_lines WHERE credit_note_id = $1
     ) t
     WHERE n.id = $1`,
    [noteId],
  );
  // Each returned line rounds to paise on its own, so allow one paisa per note line on that sale line.
  const over = await client.query(
    `SELECT l.id
     FROM credit_note_lines l
     JOIN sale_lines sl ON sl.id = l.sale_line_id
     JOIN sale_invoices i ON i.id = sl.sale_invoice_id
     CROSS JOIN LATERAL (
       SELECT COALESCE(SUM(CASE WHEN i.tax_mode = 'exclusive' THEN cl.taxable_value ELSE cl.line_total END), 0) AS value,
         COUNT(*) AS lines
       FROM credit_note_lines cl
       JOIN credit_notes c ON c.id = cl.credit_note_id
       WHERE cl.sale_line_id = l.sale_line_id AND c.status = 'posted' AND c.id <> $1
     ) prev
     WHERE l.credit_note_id = $1
       AND (CASE WHEN i.tax_mode = 'exclusive' THEN l.taxable_value ELSE l.line_total END) + prev.value
         > (CASE WHEN i.tax_mode = 'exclusive' THEN sl.taxable_value ELSE sl.line_total END) + 0.01 * (prev.lines + 1)`,
    [noteId],
  );
  if (over.rows.length > 0) throw new BadRequestException("credit exceeds the value left on the sale line");
}

async function insertLines(client: PoolClient, companyId: string, noteId: string, invoiceId: string, lines: LineInput[]): Promise<void> {
  for (const [index, line] of lines.entries()) {
    const inserted = await client.query(
      `INSERT INTO credit_note_lines (
         credit_note_id, sale_line_id, unit_id, unit_name, factor, qty, base_qty, rate, discount_amount,
         hsn, gst_percent, product_name, sku, taxable_value, line_total, sort_order
       )
       SELECT $1, sl.id, sl.unit_id, sl.unit_name, sl.factor, $4, round($4 * sl.factor, 3), sl.rate,
         CASE WHEN $4 = 0 THEN 0
              ELSE LEAST(round(sl.discount_amount * $4 / sl.qty, 2), floor(sl.rate * $4 * 100) / 100) END,
         sl.hsn, sl.gst_percent, sl.product_name, sl.sku,
         CASE
           WHEN $4 > 0 THEN 0.01
           WHEN i.tax_mode = 'exclusive' THEN $5
           ELSE GREATEST(round($5 / (1 + sl.gst_percent / 100), 2), 0.01)
         END,
         CASE WHEN $4 = 0 AND i.tax_mode = 'inclusive' THEN $5 ELSE 0 END,
         $6
       FROM sale_lines sl
       JOIN sale_invoices i ON i.id = sl.sale_invoice_id
       WHERE sl.id = $2 AND i.id = $3 AND i.company_id = $7 AND i.status = 'posted'
       RETURNING id`,
      [noteId, line.saleLineId, invoiceId, line.qty, line.amount ?? 0, index, companyId],
    );
    if (!inserted.rows[0]) throw new BadRequestException("credit note line must use a sale line of this invoice");
  }
}

async function lockPostedInvoice(client: PoolClient, companyId: string, id: string): Promise<void> {
  const result = await client.query<{ status: string }>(
    "SELECT status FROM sale_invoices WHERE id = $1 AND company_id = $2 FOR UPDATE",
    [id, companyId],
  );
  if (!result.rows[0]) throw new NotFoundException("Sale invoice not found");
  if (result.rows[0].status !== "posted") throw new BadRequestException("credit note is against a posted sale invoice");
}

async function lockDraft(client: PoolClient, companyId: string, id: string): Promise<{ sale_invoice_id: string; doc_date: Date | string }> {
  if (!isUuid(id)) throw new BadRequestException("Invalid credit note id");
  const result = await client.query<{ sale_invoice_id: string; doc_date: Date | string; status: string }>(
    "SELECT sale_invoice_id, doc_date, status FROM credit_notes WHERE id = $1 AND company_id = $2 FOR UPDATE",
    [id, companyId],
  );
  if (!result.rows[0]) throw new NotFoundException("Credit note not found");
  if (result.rows[0].status !== "draft") throw new BadRequestException("posted credit note cannot be changed");
  return result.rows[0];
}

async function takeNumbers(client: PoolClient, companyId: string, docType: string, prefix: string, fy: string, count: number): Promise<string[]> {
  await client.query(
    `INSERT INTO document_series (company_id, doc_type, fy, prefix) VALUES ($1, $2, $3, $4)
     ON CONFLICT (company_id, doc_type, fy) DO NOTHING`,
    [companyId, docType, fy, prefix],
  );
  const series = await client.query<{ next_number: number }>(
    "SELECT next_number FROM document_series WHERE company_id = $1 AND doc_type = $2 AND fy = $3 FOR UPDATE",
    [companyId, docType, fy],
  );
  await client.query(
    "UPDATE document_series SET next_number = next_number + $4 WHERE company_id = $1 AND doc_type = $2 AND fy = $3",
    [companyId, docType, fy, count],
  );
  return Array.from({ length: count }, (_, index) => `${prefix}/${fy}/${String(series.rows[0].next_number + index).padStart(4, "0")}`);
}

function toLine(row: Record<string, unknown>): CreditNoteLine {
  return {
    id: String(row.id),
    saleLineId: String(row.sale_line_id),
    productName: String(row.product_name),
    sku: String(row.sku),
    unitName: String(row.unit_name),
    factor: Number(row.factor),
    qty: Number(row.qty),
    baseQty: Number(row.base_qty),
    rate: Number(row.rate),
    discountAmount: Number(row.discount_amount),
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

function lineInputs(value: unknown): LineInput[] {
  if (!Array.isArray(value)) throw new BadRequestException("lines must be a list");
  const seen = new Set<string>();
  return value.map((entry, index) => {
    const line = knownFields(objectBody(entry), ["saleLineId", "qty", "amount"], `lines[${index}]`);
    const saleLineId = uuidField(line.saleLineId, "saleLineId");
    if (seen.has(saleLineId)) throw new BadRequestException("each sale line once");
    seen.add(saleLineId);
    const qty = decimal(line.qty, "qty");
    if (qty === 0 && !("amount" in line)) throw new BadRequestException("amount is required when qty is 0");
    if (qty > 0 && "amount" in line) throw new BadRequestException("amount is only for a price cut (qty 0); a return is valued from the sale line");
    return { saleLineId, qty, amount: qty === 0 ? money(line.amount, "amount") : null };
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

function money(value: unknown, field: string): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) throw new BadRequestException(`${field} must be greater than 0`);
  if (Math.abs(value * 100 - Math.round(value * 100)) > 1e-6) throw new BadRequestException(`${field} supports at most 2 decimal places`);
  return value;
}

function decimal(value: unknown, field: string): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) throw new BadRequestException(`${field} must be zero or greater`);
  if (Math.abs(value * 1000 - Math.round(value * 1000)) > 1e-6) throw new BadRequestException(`${field} supports at most 3 decimal places`);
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
  if (!error || typeof error !== "object" || !("code" in error)) return error instanceof Error ? error : new Error("Credit note save failed");
  const pg = error as { code: string; message?: string };
  if (pg.code === "P0001" || pg.code === "23514" || pg.code === "23503" || pg.code === "23502") {
    return new BadRequestException(pg.message ?? "Invalid credit note");
  }
  return error instanceof Error ? error : new Error("Credit note save failed");
}
