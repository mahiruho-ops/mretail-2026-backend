import { BadRequestException, Injectable, NotFoundException } from "@nestjs/common";
import type { PoolClient } from "pg";
import { knownFields } from "../common/body";
import { isUuid, MembershipService } from "../company/membership.service";
import { Database } from "../db/database";

const dueSql = `GREATEST(
  0,
  b.grand_total
  - COALESCE((SELECT SUM(amount) FROM payments pay WHERE pay.purchase_bill_id = b.id AND pay.status = 'posted'), 0)
  - COALESCE((SELECT SUM(grand_total) FROM debit_notes d WHERE d.purchase_bill_id = b.id AND d.status = 'posted'), 0)
  - COALESCE((SELECT SUM(amount) FROM purchase_credit_applications a WHERE a.purchase_bill_id = b.id), 0)
)`;

export type Payment = {
  id: string;
  purchaseBillId: string;
  purchaseBillDocNo: string | null;
  supplierName: string;
  status: "draft" | "posted";
  docNo: string | null;
  docDate: string;
  fy: string | null;
  mode: "cash" | "upi" | "bank";
  amount: number;
  note: string;
  due: number;
};

@Injectable()
export class PaymentService {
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
    const where = ["p.company_id = $1"];
    if (input.status !== undefined && input.status !== "") {
      if (input.status !== "draft" && input.status !== "posted") {
        throw new BadRequestException("status must be draft or posted");
      }
      values.push(input.status);
      where.push(`p.status = $${values.length}`);
    }
    if (input.purchaseBillId !== undefined && input.purchaseBillId !== "") {
      values.push(uuidField(input.purchaseBillId, "purchaseBillId"));
      where.push(`p.purchase_bill_id = $${values.length}`);
    }
    const filter = where.join(" AND ");
    const count = await this.database.pool.query<{ total: string }>(
      `SELECT count(*)::text AS total FROM payments p WHERE ${filter}`,
      values,
    );
    values.push(limit, offset);
    const result = await this.database.pool.query(
      `SELECT p.id, p.purchase_bill_id, p.status, p.doc_no, p.doc_date, p.fy, p.mode, p.amount, p.note,
         b.doc_no AS bill_doc_no, s.name AS supplier_name, ${dueSql}::text AS due
       FROM payments p
       JOIN purchase_bills b ON b.id = p.purchase_bill_id
       JOIN suppliers s ON s.id = b.supplier_id
       WHERE ${filter}
       ORDER BY p.doc_date DESC, p.created_at DESC
       LIMIT $${values.length - 1} OFFSET $${values.length}`,
      values,
    );
    return {
      items: result.rows.map(toPayment),
      total: Number(count.rows[0].total),
      limit,
      offset,
    };
  }

  async get(userId: string, companyId: string, id: string): Promise<Payment> {
    await this.membership.requireMember(userId, companyId);
    return this.hydrate(companyId, id);
  }

  async create(userId: string, companyId: string, body: unknown): Promise<Payment> {
    await this.membership.requireOwner(userId, companyId);
    const input = knownFields(objectBody(body), ["purchaseBillId", "docDate", "mode", "amount", "note"]);
    const purchaseBillId = uuidField(input.purchaseBillId, "purchaseBillId");
    const docDate = isoDate(input.docDate, "docDate");
    const mode = modeOf(input.mode);
    const amount = money(input.amount, "amount");
    const note = "note" in input ? text(input.note, "note") : "";
    const client = await this.database.pool.connect();
    try {
      await client.query("BEGIN");
      await lockPostedBill(client, companyId, purchaseBillId);
      const inserted = await client.query<{ id: string }>(
        `INSERT INTO payments (company_id, purchase_bill_id, doc_date, mode, amount, note, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         RETURNING id`,
        [companyId, purchaseBillId, docDate, mode, amount, note, userId],
      );
      await assertWithinDue(client, inserted.rows[0].id);
      await client.query("COMMIT");
      return this.hydrate(companyId, inserted.rows[0].id);
    } catch (error) {
      await client.query("ROLLBACK");
      throw mapError(error);
    } finally {
      client.release();
    }
  }

  async update(userId: string, companyId: string, id: string, body: unknown): Promise<Payment> {
    await this.membership.requireOwner(userId, companyId);
    const input = knownFields(objectBody(body), ["docDate", "mode", "amount", "note"]);
    const client = await this.database.pool.connect();
    try {
      await client.query("BEGIN");
      await lockDraft(client, companyId, id);
      if ("docDate" in input) {
        await client.query("UPDATE payments SET doc_date = $2 WHERE id = $1", [id, isoDate(input.docDate, "docDate")]);
      }
      if ("mode" in input) {
        await client.query("UPDATE payments SET mode = $2 WHERE id = $1", [id, modeOf(input.mode)]);
      }
      if ("amount" in input) {
        await client.query("UPDATE payments SET amount = $2 WHERE id = $1", [id, money(input.amount, "amount")]);
      }
      if ("note" in input) {
        await client.query("UPDATE payments SET note = $2 WHERE id = $1", [id, text(input.note, "note")]);
      }
      const touched = ["docDate", "mode", "amount", "note"].some((key) => key in input);
      if (!touched) throw new BadRequestException("No fields to update");
      await assertWithinDue(client, id);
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
      await client.query("DELETE FROM payments WHERE id = $1", [id]);
      await client.query("COMMIT");
      return { id };
    } catch (error) {
      await client.query("ROLLBACK");
      throw mapError(error);
    } finally {
      client.release();
    }
  }

  async post(userId: string, companyId: string, id: string): Promise<Payment> {
    await this.membership.requireOwner(userId, companyId);
    const client = await this.database.pool.connect();
    try {
      await client.query("BEGIN");
      const payment = await lockDraft(client, companyId, id);
      await lockPostedBill(client, companyId, payment.purchase_bill_id);
      await assertWithinDue(client, id);
      const fy = financialYear(day(payment.doc_date));
      const [docNo] = await takeNumbers(client, companyId, "payment", "PAY", fy, 1);
      await client.query(
        `UPDATE payments
         SET status = 'posted', doc_no = $2, fy = $3, posted_by = $4, posted_at = now()
         WHERE id = $1`,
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

  private async hydrate(companyId: string, id: string): Promise<Payment> {
    if (!isUuid(id)) throw new BadRequestException("Invalid payment id");
    const result = await this.database.pool.query(
      `SELECT p.id, p.purchase_bill_id, p.status, p.doc_no, p.doc_date, p.fy, p.mode, p.amount, p.note,
         b.doc_no AS bill_doc_no, s.name AS supplier_name, ${dueSql}::text AS due
       FROM payments p
       JOIN purchase_bills b ON b.id = p.purchase_bill_id
       JOIN suppliers s ON s.id = b.supplier_id
       WHERE p.id = $1 AND p.company_id = $2`,
      [id, companyId],
    );
    if (!result.rows[0]) throw new NotFoundException("Payment not found");
    return toPayment(result.rows[0]);
  }
}

async function lockPostedBill(client: PoolClient, companyId: string, id: string): Promise<void> {
  const result = await client.query<{ status: string }>(
    "SELECT status FROM purchase_bills WHERE id = $1 AND company_id = $2 FOR UPDATE",
    [id, companyId],
  );
  if (!result.rows[0]) throw new NotFoundException("Purchase bill not found");
  if (result.rows[0].status !== "posted") throw new BadRequestException("payment is against a posted purchase bill");
}

async function assertWithinDue(client: PoolClient, id: string): Promise<void> {
  const due = await client.query<{ over: boolean }>(
    `SELECT p.amount > ${dueSql} AS over
     FROM payments p
     JOIN purchase_bills b ON b.id = p.purchase_bill_id
     WHERE p.id = $1`,
    [id],
  );
  if (due.rows[0].over) throw new BadRequestException("payment exceeds the bill due");
}

async function lockDraft(client: PoolClient, companyId: string, id: string): Promise<{ purchase_bill_id: string; doc_date: Date | string }> {
  if (!isUuid(id)) throw new BadRequestException("Invalid payment id");
  const result = await client.query<{ purchase_bill_id: string; doc_date: Date | string; status: string }>(
    "SELECT purchase_bill_id, doc_date, status FROM payments WHERE id = $1 AND company_id = $2 FOR UPDATE",
    [id, companyId],
  );
  if (!result.rows[0]) throw new NotFoundException("Payment not found");
  if (result.rows[0].status !== "draft") throw new BadRequestException("posted payment cannot be changed");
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

function toPayment(row: Record<string, unknown>): Payment {
  return {
    id: String(row.id),
    purchaseBillId: String(row.purchase_bill_id),
    purchaseBillDocNo: (row.bill_doc_no as string | null) ?? null,
    supplierName: String(row.supplier_name),
    status: row.status as Payment["status"],
    docNo: (row.doc_no as string | null) ?? null,
    docDate: day(row.doc_date as Date | string),
    fy: (row.fy as string | null) ?? null,
    mode: row.mode as Payment["mode"],
    amount: Number(row.amount),
    note: String(row.note),
    due: Number(row.due),
  };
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

function modeOf(value: unknown): Payment["mode"] {
  if (value !== "cash" && value !== "upi" && value !== "bank") {
    throw new BadRequestException("mode must be cash, upi, or bank");
  }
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
    return error instanceof Error ? error : new Error("Payment save failed");
  }
  const pg = error as { code: string; message?: string };
  if (pg.code === "P0001" || pg.code === "23514" || pg.code === "23503" || pg.code === "23502") {
    return new BadRequestException(pg.message ?? "Invalid payment");
  }
  return error instanceof Error ? error : new Error("Payment save failed");
}
