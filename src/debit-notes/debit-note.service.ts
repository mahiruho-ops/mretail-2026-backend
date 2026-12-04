import { BadRequestException, Injectable, NotFoundException } from "@nestjs/common";
import type { PoolClient } from "pg";
import { knownFields } from "../common/body";
import { isUuid, MembershipService } from "../company/membership.service";
import { Database } from "../db/database";

const taxedSql = `
  WITH ctx AS (
    SELECT b.tax_mode,
      CASE WHEN b.supply_type = 'inter' THEN false ELSE true END AS intra
    FROM debit_notes n
    JOIN purchase_bills b ON b.id = n.purchase_bill_id
    WHERE n.id = $1
  ),
  gross AS (
    SELECT l.id, l.gst_percent, ctx.tax_mode, ctx.intra,
      CASE
        WHEN l.qty = 0 AND ctx.tax_mode = 'exclusive' THEN l.taxable_value
        WHEN l.qty = 0 THEN l.line_total
        ELSE round(l.qty * l.rate - l.discount_amount, 2)
      END AS gross
    FROM debit_note_lines l
    CROSS JOIN ctx
    WHERE l.debit_note_id = $1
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
  purchaseLineId: string;
  qty: number;
  amount: number | null;
};

export type DebitNoteLine = {
  id: string;
  purchaseLineId: string;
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

export type DebitNote = {
  id: string;
  purchaseBillId: string;
  purchaseBillDocNo: string | null;
  supplierId: string;
  supplierName: string;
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
  lines: DebitNoteLine[];
};

@Injectable()
export class DebitNoteService {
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
      if (input.status !== "draft" && input.status !== "posted") {
        throw new BadRequestException("status must be draft or posted");
      }
      values.push(input.status);
      where.push(`n.status = $${values.length}`);
    }
    if (input.purchaseBillId !== undefined && input.purchaseBillId !== "") {
      values.push(uuidField(input.purchaseBillId, "purchaseBillId"));
      where.push(`n.purchase_bill_id = $${values.length}`);
    }
    const filter = where.join(" AND ");
    const count = await this.database.pool.query<{ total: string }>(
      `SELECT count(*)::text AS total FROM debit_notes n WHERE ${filter}`,
      values,
    );
    values.push(limit, offset);
    const result = await this.database.pool.query(
      `SELECT n.id, n.status, n.doc_no, n.doc_date, n.grand_total, n.purchase_bill_id, b.doc_no AS bill_doc_no,
         COALESCE(n.supplier_name, s.name) AS supplier_name
       FROM debit_notes n
       JOIN purchase_bills b ON b.id = n.purchase_bill_id
       JOIN suppliers s ON s.id = n.supplier_id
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
        purchaseBillId: row.purchase_bill_id as string,
        purchaseBillDocNo: row.bill_doc_no as string | null,
        supplierName: row.supplier_name as string,
      })),
      total: Number(count.rows[0].total),
      limit,
      offset,
    };
  }

  async get(userId: string, companyId: string, id: string): Promise<DebitNote> {
    await this.membership.requireMember(userId, companyId);
    return this.hydrate(companyId, id);
  }

  async create(userId: string, companyId: string, body: unknown): Promise<DebitNote> {
    await this.membership.requireOwner(userId, companyId);
    const input = knownFields(objectBody(body), ["purchaseBillId", "docDate", "note", "lines"]);
    const purchaseBillId = uuidField(input.purchaseBillId, "purchaseBillId");
    const docDate = isoDate(input.docDate, "docDate");
    const note = "note" in input ? text(input.note, "note") : "";
    const lines = "lines" in input ? lineInputs(input.lines) : [];
    const client = await this.database.pool.connect();
    try {
      await client.query("BEGIN");
      await lockPostedBill(client, companyId, purchaseBillId);
      const inserted = await client.query<{ id: string }>(
        `INSERT INTO debit_notes (company_id, purchase_bill_id, supplier_id, doc_date, note, created_by)
         SELECT $1, b.id, b.supplier_id, $3, $4, $5
         FROM purchase_bills b
         WHERE b.id = $2 AND b.company_id = $1
         RETURNING id`,
        [companyId, purchaseBillId, docDate, note, userId],
      );
      await insertLines(client, companyId, inserted.rows[0].id, purchaseBillId, lines);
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

  async update(userId: string, companyId: string, id: string, body: unknown): Promise<DebitNote> {
    await this.membership.requireOwner(userId, companyId);
    const input = knownFields(objectBody(body), ["docDate", "note", "lines"]);
    const client = await this.database.pool.connect();
    try {
      await client.query("BEGIN");
      const header = await lockDraft(client, companyId, id);
      if ("docDate" in input) {
        await client.query("UPDATE debit_notes SET doc_date = $2 WHERE id = $1", [id, isoDate(input.docDate, "docDate")]);
      }
      if ("note" in input) {
        await client.query("UPDATE debit_notes SET note = $2 WHERE id = $1", [id, text(input.note, "note")]);
      }
      if ("lines" in input) {
        await client.query("DELETE FROM debit_note_lines WHERE debit_note_id = $1", [id]);
        await insertLines(client, companyId, id, header.purchase_bill_id, lineInputs(input.lines));
      }
      const touched = ["docDate", "note", "lines"].some((key) => key in input);
      if (!touched) throw new BadRequestException("No fields to update");
      await recalculate(client, id);
      await client.query("UPDATE debit_notes SET updated_at = now() WHERE id = $1", [id]);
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
      await client.query("DELETE FROM debit_notes WHERE id = $1", [id]);
      await client.query("COMMIT");
      return { id };
    } catch (error) {
      await client.query("ROLLBACK");
      throw mapError(error);
    } finally {
      client.release();
    }
  }

  async post(userId: string, companyId: string, id: string): Promise<DebitNote> {
    await this.membership.requireOwner(userId, companyId);
    const client = await this.database.pool.connect();
    try {
      await client.query("BEGIN");
      const header = await lockDraft(client, companyId, id);
      await lockPostedBill(client, companyId, header.purchase_bill_id);
      const lines = await client.query("SELECT id FROM debit_note_lines WHERE debit_note_id = $1", [id]);
      if (lines.rows.length === 0) throw new BadRequestException("Debit note needs a line");
      await recalculate(client, id);
      const overQty = await client.query(
        `SELECT l.purchase_line_id
         FROM debit_note_lines l
         JOIN purchase_lines pl ON pl.id = l.purchase_line_id
         WHERE l.debit_note_id = $1
         GROUP BY l.purchase_line_id, pl.qty
         HAVING SUM(l.qty) + COALESCE((
           SELECT SUM(dl.qty)
           FROM debit_note_lines dl
           JOIN debit_notes d ON d.id = dl.debit_note_id
           WHERE dl.purchase_line_id = l.purchase_line_id AND d.status = 'posted'
         ), 0) > pl.qty`,
        [id],
      );
      if (overQty.rows.length > 0) throw new BadRequestException("returned qty exceeds the purchase line");
      const missing = await client.query(
        `SELECT l.id
         FROM debit_note_lines l
         LEFT JOIN stock_lots sl ON sl.purchase_line_id = l.purchase_line_id
         WHERE l.debit_note_id = $1 AND l.base_qty > 0 AND sl.id IS NULL`,
        [id],
      );
      if (missing.rows.length > 0) throw new BadRequestException("purchase line has no stock lot");
      const lots = await client.query<{ over: boolean }>(
        `SELECT (l.base_qty > sl.qty_on_hand) AS over
         FROM debit_note_lines l
         JOIN stock_lots sl ON sl.purchase_line_id = l.purchase_line_id
         WHERE l.debit_note_id = $1 AND l.base_qty > 0
         ORDER BY sl.id
         FOR UPDATE OF sl`,
        [id],
      );
      if (lots.rows.some((row) => row.over)) throw new BadRequestException("returned qty exceeds stock on the lot");
      await client.query(
        `UPDATE stock_lots sl
         SET qty_on_hand = sl.qty_on_hand - l.base_qty
         FROM debit_note_lines l
         WHERE l.debit_note_id = $1 AND sl.purchase_line_id = l.purchase_line_id AND l.base_qty > 0`,
        [id],
      );
      const fy = financialYear(day(header.doc_date));
      const [docNo] = await takeNumbers(client, companyId, "debit_note", "DN", fy, 1);
      await client.query(
        `UPDATE debit_notes n
         SET status = 'posted', doc_no = $2, fy = $3, supply_type = b.supply_type,
           supplier_name = b.supplier_name, supplier_gstin = b.supplier_gstin,
           supplier_address = b.supplier_address, supplier_state_code = b.supplier_state_code,
           supplier_state_name = b.supplier_state_name, company_legal_name = b.company_legal_name,
           company_address = b.company_address, company_state_code = b.company_state_code,
           company_gstin = b.company_gstin, posted_by = $4, posted_at = now(), updated_at = now()
         FROM purchase_bills b
         WHERE n.id = $1 AND b.id = n.purchase_bill_id`,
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

  private async hydrate(companyId: string, id: string): Promise<DebitNote> {
    if (!isUuid(id)) throw new BadRequestException("Invalid debit note id");
    const header = await this.database.pool.query(
      `SELECT n.*, b.doc_no AS bill_doc_no, b.tax_mode, s.name AS live_supplier_name
       FROM debit_notes n
       JOIN purchase_bills b ON b.id = n.purchase_bill_id
       JOIN suppliers s ON s.id = n.supplier_id
       WHERE n.id = $1 AND n.company_id = $2`,
      [id, companyId],
    );
    if (!header.rows[0]) throw new NotFoundException("Debit note not found");
    const row = header.rows[0];
    const lines = await this.database.pool.query(
      "SELECT * FROM debit_note_lines WHERE debit_note_id = $1 ORDER BY sort_order, id",
      [id],
    );
    return {
      id: row.id,
      purchaseBillId: row.purchase_bill_id,
      purchaseBillDocNo: row.bill_doc_no,
      supplierId: row.supplier_id,
      supplierName: row.supplier_name ?? row.live_supplier_name,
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
     JOIN debit_note_lines l ON l.id = t.id`,
    [noteId],
  );
  if (preview.rows.some((row) => Number(row.qty) === 0 && Number(row.taxable) <= 0)) {
    throw new BadRequestException("a price cut must reverse a taxable amount");
  }
  await client.query(
    `UPDATE debit_note_lines l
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
    `UPDATE debit_notes n
     SET taxable_total = t.taxable,
       cgst_total = t.cgst,
       sgst_total = t.sgst,
       igst_total = t.igst,
       round_off = round(t.line_total, 0) - t.line_total,
       grand_total = round(t.line_total, 0)
     FROM (
       SELECT COALESCE(SUM(taxable_value), 0) AS taxable,
         COALESCE(SUM(cgst_amount), 0) AS cgst,
         COALESCE(SUM(sgst_amount), 0) AS sgst,
         COALESCE(SUM(igst_amount), 0) AS igst,
         COALESCE(SUM(line_total), 0) AS line_total
       FROM debit_note_lines WHERE debit_note_id = $1
     ) t
     WHERE n.id = $1`,
    [noteId],
  );
  // Each returned line rounds to paise on its own, so allow one paisa per note line on that purchase line.
  const over = await client.query(
    `SELECT l.id
     FROM debit_note_lines l
     JOIN purchase_lines pl ON pl.id = l.purchase_line_id
     JOIN purchase_bills b ON b.id = pl.purchase_bill_id
     CROSS JOIN LATERAL (
       SELECT COALESCE(SUM(CASE WHEN b.tax_mode = 'exclusive' THEN dl.taxable_value ELSE dl.line_total END), 0) AS value,
         COUNT(*) AS lines
       FROM debit_note_lines dl
       JOIN debit_notes d ON d.id = dl.debit_note_id
       WHERE dl.purchase_line_id = l.purchase_line_id AND d.status = 'posted' AND d.id <> $1
     ) prev
     WHERE l.debit_note_id = $1
       AND (CASE WHEN b.tax_mode = 'exclusive' THEN l.taxable_value ELSE l.line_total END) + prev.value
         > (CASE WHEN b.tax_mode = 'exclusive' THEN pl.taxable_value ELSE pl.line_total END) + 0.01 * (prev.lines + 1)`,
    [noteId],
  );
  if (over.rows.length > 0) throw new BadRequestException("debit exceeds the value left on the purchase line");
}

async function insertLines(client: PoolClient, companyId: string, noteId: string, billId: string, lines: LineInput[]): Promise<void> {
  for (const [index, line] of lines.entries()) {
    const inserted = await client.query(
      `INSERT INTO debit_note_lines (
         debit_note_id, purchase_line_id, unit_id, unit_name, factor, qty, base_qty, rate, discount_amount,
         hsn, gst_percent, product_name, sku, taxable_value, line_total, sort_order
       )
       SELECT $1, pl.id, pl.unit_id, pl.unit_name, pl.factor, $4, round($4 * pl.factor, 3), pl.rate,
         CASE WHEN $4 = 0 THEN 0
              ELSE LEAST(round(pl.discount_amount * $4 / pl.qty, 2), floor(pl.rate * $4 * 100) / 100) END,
         pl.hsn, pl.gst_percent, pl.product_name, pl.sku,
         CASE
           WHEN $4 > 0 THEN 0.01
           WHEN b.tax_mode = 'exclusive' THEN $5
           ELSE GREATEST(round($5 / (1 + pl.gst_percent / 100), 2), 0.01)
         END,
         CASE WHEN $4 = 0 AND b.tax_mode = 'inclusive' THEN $5 ELSE 0 END,
         $6
       FROM purchase_lines pl
       JOIN purchase_bills b ON b.id = pl.purchase_bill_id
       WHERE pl.id = $2 AND b.id = $3 AND b.company_id = $7 AND b.status = 'posted'
       RETURNING id`,
      [noteId, line.purchaseLineId, billId, line.qty, line.amount ?? 0, index, companyId],
    );
    if (!inserted.rows[0]) throw new BadRequestException("debit note line must use a purchase line of this bill");
  }
}

async function lockPostedBill(client: PoolClient, companyId: string, id: string): Promise<void> {
  const result = await client.query<{ status: string }>(
    "SELECT status FROM purchase_bills WHERE id = $1 AND company_id = $2 FOR UPDATE",
    [id, companyId],
  );
  if (!result.rows[0]) throw new NotFoundException("Purchase bill not found");
  if (result.rows[0].status !== "posted") throw new BadRequestException("debit note is against a posted purchase bill");
}

async function lockDraft(client: PoolClient, companyId: string, id: string): Promise<{ purchase_bill_id: string; doc_date: Date | string }> {
  if (!isUuid(id)) throw new BadRequestException("Invalid debit note id");
  const result = await client.query<{ purchase_bill_id: string; doc_date: Date | string; status: string }>(
    "SELECT purchase_bill_id, doc_date, status FROM debit_notes WHERE id = $1 AND company_id = $2 FOR UPDATE",
    [id, companyId],
  );
  if (!result.rows[0]) throw new NotFoundException("Debit note not found");
  if (result.rows[0].status !== "draft") throw new BadRequestException("posted debit note cannot be changed");
  return result.rows[0];
}

async function takeNumbers(client: PoolClient, companyId: string, docType: string, prefix: string, fy: string, count: number): Promise<string[]> {
  await client.query(
    `INSERT INTO document_series (company_id, doc_type, fy, prefix)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (company_id, doc_type, fy) DO NOTHING`,
    [companyId, docType, fy, prefix],
  );
  const series = await client.query<{ next_number: number }>(
    `SELECT next_number FROM document_series
     WHERE company_id = $1 AND doc_type = $2 AND fy = $3
     FOR UPDATE`,
    [companyId, docType, fy],
  );
  await client.query(
    `UPDATE document_series SET next_number = next_number + $4
     WHERE company_id = $1 AND doc_type = $2 AND fy = $3`,
    [companyId, docType, fy, count],
  );
  return Array.from({ length: count }, (_, index) => `${prefix}/${fy}/${String(series.rows[0].next_number + index).padStart(4, "0")}`);
}

function toLine(row: Record<string, unknown>): DebitNoteLine {
  return {
    id: String(row.id),
    purchaseLineId: String(row.purchase_line_id),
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
    const line = knownFields(objectBody(entry), ["purchaseLineId", "qty", "amount"], `lines[${index}]`);
    const purchaseLineId = uuidField(line.purchaseLineId, "purchaseLineId");
    if (seen.has(purchaseLineId)) throw new BadRequestException("each purchase line once");
    seen.add(purchaseLineId);
    const qty = decimal(line.qty, "qty");
    if (qty === 0 && !("amount" in line)) throw new BadRequestException("amount is required when qty is 0");
    if (qty > 0 && "amount" in line) throw new BadRequestException("amount is only for a price cut (qty 0); a return is valued from the bill line");
    return {
      purchaseLineId,
      qty,
      amount: qty === 0 ? money(line.amount, "amount") : null,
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

function money(value: unknown, field: string): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    throw new BadRequestException(`${field} must be greater than 0`);
  }
  if (Math.abs(value * 100 - Math.round(value * 100)) > 1e-6) {
    throw new BadRequestException(`${field} supports at most 2 decimal places`);
  }
  return value;
}

function decimal(value: unknown, field: string): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    throw new BadRequestException(`${field} must be zero or greater`);
  }
  if (Math.abs(value * 1000 - Math.round(value * 1000)) > 1e-6) {
    throw new BadRequestException(`${field} supports at most 3 decimal places`);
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
    return error instanceof Error ? error : new Error("Debit note save failed");
  }
  const pg = error as { code: string; message?: string };
  if (pg.code === "P0001" || pg.code === "23514" || pg.code === "23503" || pg.code === "23502") {
    return new BadRequestException(pg.message ?? "Invalid debit note");
  }
  return error instanceof Error ? error : new Error("Debit note save failed");
}
