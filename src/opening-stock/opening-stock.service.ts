import { BadRequestException, Injectable, NotFoundException } from "@nestjs/common";
import type { PoolClient } from "pg";
import { knownFields } from "../common/body";
import { hsnValue } from "../common/gst";
import { isUuid, MembershipService } from "../company/membership.service";
import { Database } from "../db/database";
import { takeNumbers } from "../common/series";

export type OpeningLine = {
  id: string;
  productId: string;
  batchNo: string | null;
  expiryDate: string | null;
  unitId: string;
  unitName: string;
  factor: number;
  qty: number;
  baseQty: number;
  unitCost: number;
  mrp: number | null;
  hsn: string;
  gstPercent: number;
  sortOrder: number;
};

export type StockLot = {
  id: string;
  productId: string;
  openingStockLineId: string;
  batchNo: string | null;
  expiryDate: string | null;
  qtyOnHand: number;
  unitCost: number;
  mrp: number | null;
  hsn: string;
  gstPercent: number;
};

export type OpeningStock = {
  id: string;
  status: "draft" | "posted";
  docNo: string | null;
  docDate: string;
  fy: string | null;
  note: string;
  createdBy: string;
  postedBy: string | null;
  postedAt: string | null;
  createdAt: string;
  updatedAt: string;
  lines: OpeningLine[];
  lots: StockLot[];
};

export type OpeningStockPage = {
  items: Array<Pick<OpeningStock, "id" | "status" | "docNo" | "docDate" | "note" | "createdAt">>;
  total: number;
  limit: number;
  offset: number;
};

type HeaderRow = {
  id: string;
  status: "draft" | "posted";
  doc_no: string | null;
  doc_date: Date | string;
  fy: string | null;
  note: string;
  created_by: string;
  posted_by: string | null;
  posted_at: Date | null;
  created_at: Date;
  updated_at: Date;
};

@Injectable()
export class OpeningStockService {
  constructor(
    private readonly database: Database,
    private readonly membership: MembershipService,
  ) {}

  async list(userId: string, companyId: string, query: unknown): Promise<OpeningStockPage> {
    await this.membership.requireMember(userId, companyId);
    const input = record(query);
    const limit = pageSize(input.limit);
    const offset = pageOffset(input.offset);
    const values: unknown[] = [companyId];
    const where = ["company_id = $1"];
    if (input.status !== undefined && input.status !== "") {
      if (input.status !== "draft" && input.status !== "posted") {
        throw new BadRequestException("status must be draft or posted");
      }
      values.push(input.status);
      where.push(`status = $${values.length}`);
    }
    const filter = where.join(" AND ");
    const count = await this.database.pool.query<{ total: string }>(
      `SELECT count(*)::text AS total FROM opening_stocks WHERE ${filter}`,
      values,
    );
    values.push(limit, offset);
    const result = await this.database.pool.query<HeaderRow>(
      `SELECT id, status, doc_no, doc_date, note, created_at
       FROM opening_stocks WHERE ${filter}
       ORDER BY doc_date DESC, created_at DESC
       LIMIT $${values.length - 1} OFFSET $${values.length}`,
      values,
    );
    return {
      items: result.rows.map((row) => ({
        id: row.id,
        status: row.status,
        docNo: row.doc_no,
        docDate: day(row.doc_date),
        note: row.note,
        createdAt: row.created_at.toISOString(),
      })),
      total: Number(count.rows[0].total),
      limit,
      offset,
    };
  }

  async get(userId: string, companyId: string, id: string): Promise<OpeningStock> {
    await this.membership.requireMember(userId, companyId);
    if (!isUuid(id)) throw new BadRequestException("Invalid opening stock id");
    const header = await this.database.pool.query<HeaderRow>(
      `SELECT * FROM opening_stocks WHERE id = $1 AND company_id = $2`,
      [id, companyId],
    );
    if (!header.rows[0]) throw new NotFoundException("Opening stock not found");
    return this.hydrate(header.rows[0]);
  }

  async create(userId: string, companyId: string, body: unknown): Promise<OpeningStock> {
    await this.membership.requireOwner(userId, companyId);
    const input = knownFields(objectBody(body), ["docDate", "note", "lines"]);
    const docDate = isoDate(input.docDate, "docDate");
    const note = "note" in input ? text(input.note, "note") : "";
    const lines = "lines" in input ? lineInputs(input.lines) : [];
    const client = await this.database.pool.connect();
    try {
      await client.query("BEGIN");
      const inserted = await client.query<HeaderRow>(
        `INSERT INTO opening_stocks (company_id, doc_date, note, created_by)
         VALUES ($1, $2, $3, $4) RETURNING *`,
        [companyId, docDate, note, userId],
      );
      await insertLines(client, companyId, inserted.rows[0].id, lines);
      await assertCostWithinMrp(client, inserted.rows[0].id);
      await client.query("COMMIT");
      return this.hydrate(inserted.rows[0]);
    } catch (error) {
      await client.query("ROLLBACK");
      throw mapError(error);
    } finally {
      client.release();
    }
  }

  async update(userId: string, companyId: string, id: string, body: unknown): Promise<OpeningStock> {
    await this.membership.requireOwner(userId, companyId);
    const input = knownFields(objectBody(body), ["docDate", "note", "lines"]);
    const client = await this.database.pool.connect();
    try {
      await client.query("BEGIN");
      const header = await lockDraft(client, companyId, id);
      const sets: string[] = [];
      const values: unknown[] = [];
      const set = (column: string, value: unknown) => {
        values.push(value);
        sets.push(`${column} = $${values.length}`);
      };
      if ("docDate" in input) set("doc_date", isoDate(input.docDate, "docDate"));
      if ("note" in input) set("note", text(input.note, "note"));
      if ("lines" in input) {
        await client.query("DELETE FROM opening_stock_lines WHERE opening_stock_id = $1", [id]);
        await insertLines(client, companyId, id, lineInputs(input.lines));
        await assertCostWithinMrp(client, id);
      }
      if (sets.length === 0 && !("lines" in input)) throw new BadRequestException("No fields to update");
      sets.push("updated_at = now()");
      values.push(id);
      const updated = await client.query<HeaderRow>(
        `UPDATE opening_stocks SET ${sets.join(", ")} WHERE id = $${values.length} RETURNING *`,
        values,
      );
      await client.query("COMMIT");
      return this.hydrate(updated.rows[0] ?? header);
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
      await client.query("DELETE FROM opening_stocks WHERE id = $1", [id]);
      await client.query("COMMIT");
      return { id };
    } catch (error) {
      await client.query("ROLLBACK");
      throw mapError(error);
    } finally {
      client.release();
    }
  }

  async post(userId: string, companyId: string, id: string): Promise<OpeningStock> {
    await this.membership.requireOwner(userId, companyId);
    const client = await this.database.pool.connect();
    try {
      await client.query("BEGIN");
      const header = await lockDraft(client, companyId, id);
      const lines = await client.query<{ id: string; product_id: string; batch_no: string | null; expiry_date: Date | string | null }>(
        `SELECT l.id, l.product_id, l.batch_no, l.expiry_date, p.type, p.track_batch, p.track_expiry, p.is_active
         FROM opening_stock_lines l
         JOIN products p ON p.id = l.product_id
         WHERE l.opening_stock_id = $1
         ORDER BY l.sort_order`,
        [id],
      );
      if (lines.rows.length === 0) throw new BadRequestException("Opening stock needs a line");
      for (const line of lines.rows) {
        const product = line as typeof line & { type: string; track_batch: boolean; track_expiry: boolean; is_active: boolean };
        if (product.type !== "physical" || !product.is_active) {
          throw new BadRequestException("opening stock lines must be active physical products");
        }
        if (product.track_batch && !product.batch_no) throw new BadRequestException("batch number is required");
        if (product.track_expiry && !product.expiry_date) throw new BadRequestException("expiry date is required");
      }
      await assertCostWithinMrp(client, id);
      const fy = financialYear(day(header.doc_date));
      const [docNo] = await takeNumbers(client, companyId, "opening_stock", fy, 1);
      await client.query(
        `INSERT INTO stock_lots (
           company_id, product_id, opening_stock_line_id, batch_no, expiry_date, qty_on_hand, unit_cost, mrp, hsn, gst_percent
         )
         SELECT $2, product_id, id, batch_no, expiry_date, base_qty, round(unit_cost / factor, 2), round(mrp / factor, 4), hsn, gst_percent
         FROM opening_stock_lines WHERE opening_stock_id = $1`,
        [id, companyId],
      );
      const posted = await client.query<HeaderRow>(
        `UPDATE opening_stocks
         SET status = 'posted', doc_no = $2, fy = $3, posted_by = $4, posted_at = now(), updated_at = now()
         WHERE id = $1 RETURNING *`,
        [id, docNo, fy, userId],
      );
      await client.query("COMMIT");
      return this.hydrate(posted.rows[0]);
    } catch (error) {
      await client.query("ROLLBACK");
      throw mapError(error);
    } finally {
      client.release();
    }
  }

  private async hydrate(header: HeaderRow): Promise<OpeningStock> {
    const lines = await this.database.pool.query<LineRow>(
      `SELECT id, product_id, batch_no, expiry_date, unit_id, unit_name, factor, qty, base_qty, unit_cost, mrp, hsn, gst_percent, sort_order
       FROM opening_stock_lines WHERE opening_stock_id = $1 ORDER BY sort_order, id`,
      [header.id],
    );
    const lots =
      header.status === "posted" && lines.rows.length > 0
        ? await this.database.pool.query<LotRow>(
            `SELECT id, product_id, opening_stock_line_id, batch_no, expiry_date, qty_on_hand, unit_cost, mrp, hsn, gst_percent
             FROM stock_lots WHERE opening_stock_line_id = ANY($1::uuid[])
             ORDER BY created_at, id`,
            [lines.rows.map((line) => line.id)],
          )
        : { rows: [] };
    return {
      id: header.id,
      status: header.status,
      docNo: header.doc_no,
      docDate: day(header.doc_date),
      fy: header.fy,
      note: header.note,
      createdBy: header.created_by,
      postedBy: header.posted_by,
      postedAt: header.posted_at ? header.posted_at.toISOString() : null,
      createdAt: header.created_at.toISOString(),
      updatedAt: header.updated_at.toISOString(),
      lines: lines.rows.map(toLine),
      lots: lots.rows.map(toLot),
    };
  }
}

type LineInput = {
  productId: string;
  unitId: string;
  qty: number;
  unitCost: number;
  mrp: number | null;
  hsn: string | null;
  gstPercent: number | null;
  batchNo: string | null;
  expiryDate: string | null;
};

async function insertLines(client: PoolClient, companyId: string, openingStockId: string, lines: LineInput[]): Promise<void> {
  for (const [index, line] of lines.entries()) {
    const inserted = await client.query<{ track_batch: boolean; track_expiry: boolean }>(
      `WITH inserted AS (
         INSERT INTO opening_stock_lines (
           opening_stock_id, product_id, batch_no, expiry_date, unit_id, unit_name, factor,
           qty, base_qty, unit_cost, mrp, hsn, gst_percent, sort_order
         )
         SELECT $1, p.id, $4, $5, u.id, u.name, u.factor,
           $6, round($6 * u.factor, 3), $7, $12, COALESCE($8, p.hsn), COALESCE($9, p.gst_percent), $10
         FROM products p
         JOIN units u ON u.id = $3 AND u.company_id = p.company_id
         WHERE p.id = $2 AND p.company_id = $11 AND p.type = 'physical' AND p.is_active
         RETURNING product_id
       )
       SELECT p.track_batch, p.track_expiry FROM inserted JOIN products p ON p.id = inserted.product_id`,
      [
        openingStockId,
        line.productId,
        line.unitId,
        line.batchNo,
        line.expiryDate,
        line.qty,
        line.unitCost,
        line.hsn,
        line.gstPercent,
        index,
        companyId,
        line.mrp,
      ],
    );
    if (!inserted.rows[0]) {
      throw new BadRequestException("line needs an active physical product and a unit of this shop");
    }
    if (inserted.rows[0].track_batch && !line.batchNo) throw new BadRequestException("batch number is required");
    if (inserted.rows[0].track_expiry && !line.expiryDate) throw new BadRequestException("expiry date is required");
  }
}

async function assertCostWithinMrp(client: PoolClient, openingStockId: string): Promise<void> {
  const result = await client.query<{ sort_order: number; name: string; unit_cost: string; mrp: string }>(
    `SELECT l.sort_order, p.name, l.unit_cost::text, l.mrp::text
     FROM opening_stock_lines l JOIN products p ON p.id = l.product_id
     WHERE l.opening_stock_id = $1 AND l.mrp IS NOT NULL AND l.unit_cost > l.mrp
     ORDER BY l.sort_order, l.id
     LIMIT 1`,
    [openingStockId],
  );
  const line = result.rows[0];
  if (line) {
    throw new BadRequestException(`Line ${line.sort_order + 1} (${line.name}): unit cost (${line.unit_cost}) exceeds MRP (${line.mrp})`);
  }
}

async function lockDraft(client: PoolClient, companyId: string, id: string): Promise<HeaderRow> {
  if (!isUuid(id)) throw new BadRequestException("Invalid opening stock id");
  const result = await client.query<HeaderRow>(
    "SELECT * FROM opening_stocks WHERE id = $1 AND company_id = $2 FOR UPDATE",
    [id, companyId],
  );
  if (!result.rows[0]) throw new NotFoundException("Opening stock not found");
  if (result.rows[0].status !== "draft") {
    throw new BadRequestException("posted opening stock cannot be changed");
  }
  return result.rows[0];
}

type LineRow = {
  id: string;
  product_id: string;
  batch_no: string | null;
  expiry_date: Date | string | null;
  unit_id: string;
  unit_name: string;
  factor: string;
  qty: string;
  base_qty: string;
  unit_cost: string;
  mrp: string | null;
  hsn: string;
  gst_percent: string;
  sort_order: number;
};

type LotRow = {
  id: string;
  product_id: string;
  opening_stock_line_id: string;
  batch_no: string | null;
  expiry_date: Date | string | null;
  qty_on_hand: string;
  unit_cost: string;
  mrp: string | null;
  hsn: string;
  gst_percent: string;
};

function toLine(row: LineRow): OpeningLine {
  return {
    id: row.id,
    productId: row.product_id,
    batchNo: row.batch_no,
    expiryDate: row.expiry_date ? day(row.expiry_date) : null,
    unitId: row.unit_id,
    unitName: row.unit_name,
    factor: Number(row.factor),
    qty: Number(row.qty),
    baseQty: Number(row.base_qty),
    unitCost: Number(row.unit_cost),
    mrp: row.mrp === null ? null : Number(row.mrp),
    hsn: row.hsn,
    gstPercent: Number(row.gst_percent),
    sortOrder: row.sort_order,
  };
}

function toLot(row: LotRow): StockLot {
  return {
    id: row.id,
    productId: row.product_id,
    openingStockLineId: row.opening_stock_line_id,
    batchNo: row.batch_no,
    expiryDate: row.expiry_date ? day(row.expiry_date) : null,
    qtyOnHand: Number(row.qty_on_hand),
    unitCost: Number(row.unit_cost),
    mrp: row.mrp === null ? null : Number(row.mrp),
    hsn: row.hsn,
    gstPercent: Number(row.gst_percent),
  };
}

function lineInputs(value: unknown): LineInput[] {
  if (!Array.isArray(value)) throw new BadRequestException("lines must be a list");
  return value.map((entry, index) => {
    const line = knownFields(
      objectBody(entry),
      ["productId", "unitId", "qty", "unitCost", "mrp", "hsn", "gstPercent", "batchNo", "expiryDate"],
      `lines[${index}]`,
    );
    return {
      productId: uuidField(line.productId, "productId"),
      unitId: uuidField(line.unitId, "unitId"),
      qty: decimal(line.qty, "qty", 3, false),
      unitCost: decimal(line.unitCost, "unitCost", 2, true),
      mrp: "mrp" in line && line.mrp !== null ? decimal(line.mrp, "mrp", 2, true) : null,
      hsn: "hsn" in line && line.hsn !== null ? hsnValue(line.hsn) : null,
      gstPercent: "gstPercent" in line ? gst(line.gstPercent) : null,
      batchNo: "batchNo" in line ? blankToNull(text(line.batchNo, "batchNo")) : null,
      expiryDate: "expiryDate" in line && line.expiryDate !== null && line.expiryDate !== "" ? isoDate(line.expiryDate, "expiryDate") : null,
    };
  });
}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return value as Record<string, unknown>;
}

function objectBody(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new BadRequestException("Expected an object");
  }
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

function gst(value: unknown): number {
  if (value !== 0 && value !== 5 && value !== 12 && value !== 18 && value !== 28) {
    throw new BadRequestException("gstPercent must be 0, 5, 12, 18, or 28");
  }
  return value;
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
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new BadRequestException(`${field} must be a date`);
  }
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
  const month = String(value.getMonth() + 1).padStart(2, "0");
  const date = String(value.getDate()).padStart(2, "0");
  return `${value.getFullYear()}-${month}-${date}`;
}

function pageSize(value: unknown): number {
  if (value === undefined || value === "") return 50;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 100) {
    throw new BadRequestException("limit must be an integer from 1 to 100");
  }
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
    return error instanceof Error ? error : new Error("Opening stock save failed");
  }
  const pg = error as { code: string; message?: string };
  if (pg.code === "P0001" || pg.code === "23514" || pg.code === "23503") {
    return new BadRequestException(pg.message ?? "Invalid opening stock");
  }
  return error instanceof Error ? error : new Error("Opening stock save failed");
}
