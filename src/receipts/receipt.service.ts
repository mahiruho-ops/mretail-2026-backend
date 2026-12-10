import { BadRequestException, Injectable, NotFoundException } from "@nestjs/common";
import type { PoolClient } from "pg";
import { knownFields } from "../common/body";
import { isUuid, MembershipService } from "../company/membership.service";
import { Database } from "../db/database";
import { takeNumbers } from "../common/series";
import {
  detailsOf,
  detailValues,
  modeOf,
  parsePaymentDetails,
  PAYMENT_DETAIL_FIELDS,
  type PaymentDetails,
  type PaymentMode,
} from "../common/payment-details";

const receiptFields = ["docDate", "mode", "amount", "note", ...PAYMENT_DETAIL_FIELDS];

const dueSql = `GREATEST(
  0,
  i.grand_total
  - COALESCE((SELECT SUM(amount) FROM receipts r WHERE r.sale_invoice_id = i.id AND r.status = 'posted'), 0)
  - COALESCE((SELECT SUM(grand_total) FROM credit_notes n WHERE n.sale_invoice_id = i.id AND n.status = 'posted'), 0)
  - COALESCE((SELECT SUM(amount) FROM sale_credit_applications a WHERE a.sale_invoice_id = i.id), 0)
)`;

export type Receipt = {
  id: string;
  saleInvoiceId: string;
  saleInvoiceDocNo: string | null;
  customerName: string;
  status: "draft" | "posted";
  docNo: string | null;
  docDate: string;
  fy: string | null;
  mode: PaymentMode;
  amount: number;
  note: string;
  due: number;
} & PaymentDetails;

@Injectable()
export class ReceiptService {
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
    const where = ["r.company_id = $1"];
    if (input.status !== undefined && input.status !== "") {
      if (input.status !== "draft" && input.status !== "posted") throw new BadRequestException("status must be draft or posted");
      values.push(input.status);
      where.push(`r.status = $${values.length}`);
    }
    if (input.saleInvoiceId !== undefined && input.saleInvoiceId !== "") {
      values.push(uuidField(input.saleInvoiceId, "saleInvoiceId"));
      where.push(`r.sale_invoice_id = $${values.length}`);
    }
    const filter = where.join(" AND ");
    const count = await this.database.pool.query<{ total: string }>(
      `SELECT count(*)::text AS total FROM receipts r WHERE ${filter}`,
      values,
    );
    values.push(limit, offset);
    const result = await this.database.pool.query(
      `SELECT r.id, r.sale_invoice_id, r.status, r.doc_no, r.doc_date, r.fy, r.mode, r.amount, r.note,
         r.reference_no, r.upi_id, r.card_last4, r.card_network,
         i.doc_no AS invoice_doc_no, c.name AS customer_name, ${dueSql}::text AS due
       FROM receipts r
       JOIN sale_invoices i ON i.id = r.sale_invoice_id
       JOIN customers c ON c.id = i.customer_id
       WHERE ${filter}
       ORDER BY r.doc_date DESC, r.created_at DESC
       LIMIT $${values.length - 1} OFFSET $${values.length}`,
      values,
    );
    return {
      items: result.rows.map(toReceipt),
      total: Number(count.rows[0].total),
      limit,
      offset,
    };
  }

  async get(userId: string, companyId: string, id: string): Promise<Receipt> {
    await this.membership.requireMember(userId, companyId);
    return this.hydrate(companyId, id);
  }

  async create(userId: string, companyId: string, body: unknown): Promise<Receipt> {
    await this.membership.requireOwner(userId, companyId);
    const input = knownFields(objectBody(body), ["saleInvoiceId", ...receiptFields]);
    const saleInvoiceId = uuidField(input.saleInvoiceId, "saleInvoiceId");
    const docDate = isoDate(input.docDate, "docDate");
    const mode = modeOf(input.mode);
    const details = parsePaymentDetails(input, mode);
    const amount = money(input.amount, "amount");
    const note = "note" in input ? text(input.note, "note") : "";
    const client = await this.database.pool.connect();
    try {
      await client.query("BEGIN");
      await lockPostedInvoice(client, companyId, saleInvoiceId);
      const inserted = await client.query<{ id: string }>(
        `INSERT INTO receipts (company_id, sale_invoice_id, doc_date, mode, amount, note, created_by, reference_no, upi_id, card_last4, card_network)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
         RETURNING id`,
        [companyId, saleInvoiceId, docDate, mode, amount, note, userId, ...detailValues(details)],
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

  async update(userId: string, companyId: string, id: string, body: unknown): Promise<Receipt> {
    await this.membership.requireOwner(userId, companyId);
    const input = knownFields(objectBody(body), receiptFields);
    const client = await this.database.pool.connect();
    try {
      await client.query("BEGIN");
      const current = await lockDraft(client, companyId, id);
      if (!receiptFields.some((key) => key in input)) throw new BadRequestException("No fields to update");
      const mode = "mode" in input ? modeOf(input.mode) : current.mode;
      const details = parsePaymentDetails(input, mode, detailsOf(current));
      await client.query(
        `UPDATE receipts
         SET doc_date = $2, mode = $3, amount = $4, note = $5, reference_no = $6, upi_id = $7, card_last4 = $8, card_network = $9
         WHERE id = $1`,
        [
          id,
          "docDate" in input ? isoDate(input.docDate, "docDate") : current.doc_date,
          mode,
          "amount" in input ? money(input.amount, "amount") : current.amount,
          "note" in input ? text(input.note, "note") : current.note,
          ...detailValues(details),
        ],
      );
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
      await client.query("DELETE FROM receipts WHERE id = $1", [id]);
      await client.query("COMMIT");
      return { id };
    } catch (error) {
      await client.query("ROLLBACK");
      throw mapError(error);
    } finally {
      client.release();
    }
  }

  async post(userId: string, companyId: string, id: string): Promise<Receipt> {
    await this.membership.requireOwner(userId, companyId);
    const client = await this.database.pool.connect();
    try {
      await client.query("BEGIN");
      const receipt = await lockDraft(client, companyId, id);
      await lockPostedInvoice(client, companyId, receipt.sale_invoice_id);
      await assertWithinDue(client, id);
      const fy = financialYear(day(receipt.doc_date));
      const [docNo] = await takeNumbers(client, companyId, "receipt", fy, 1);
      await client.query(
        `UPDATE receipts SET status = 'posted', doc_no = $2, fy = $3, posted_by = $4, posted_at = now() WHERE id = $1`,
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

  private async hydrate(companyId: string, id: string): Promise<Receipt> {
    if (!isUuid(id)) throw new BadRequestException("Invalid receipt id");
    const result = await this.database.pool.query(
      `SELECT r.id, r.sale_invoice_id, r.status, r.doc_no, r.doc_date, r.fy, r.mode, r.amount, r.note,
         r.reference_no, r.upi_id, r.card_last4, r.card_network,
         i.doc_no AS invoice_doc_no, c.name AS customer_name, ${dueSql}::text AS due
       FROM receipts r
       JOIN sale_invoices i ON i.id = r.sale_invoice_id
       JOIN customers c ON c.id = i.customer_id
       WHERE r.id = $1 AND r.company_id = $2`,
      [id, companyId],
    );
    if (!result.rows[0]) throw new NotFoundException("Receipt not found");
    return toReceipt(result.rows[0]);
  }
}

async function lockPostedInvoice(client: PoolClient, companyId: string, id: string): Promise<void> {
  const result = await client.query<{ status: string }>(
    "SELECT status FROM sale_invoices WHERE id = $1 AND company_id = $2 FOR UPDATE",
    [id, companyId],
  );
  if (!result.rows[0]) throw new NotFoundException("Sale invoice not found");
  if (result.rows[0].status !== "posted") throw new BadRequestException("receipt is against a posted sale invoice");
}

async function assertWithinDue(client: PoolClient, id: string): Promise<void> {
  const due = await client.query<{ over: boolean }>(
    `SELECT r.amount > ${dueSql} AS over
     FROM receipts r
     JOIN sale_invoices i ON i.id = r.sale_invoice_id
     WHERE r.id = $1`,
    [id],
  );
  if (due.rows[0].over) throw new BadRequestException("receipt exceeds the invoice due");
}

type DraftRow = {
  sale_invoice_id: string;
  doc_date: string;
  status: string;
  mode: PaymentMode;
  amount: string;
  note: string;
  reference_no: string | null;
  upi_id: string | null;
  card_last4: string | null;
  card_network: string | null;
};

async function lockDraft(client: PoolClient, companyId: string, id: string): Promise<DraftRow> {
  if (!isUuid(id)) throw new BadRequestException("Invalid receipt id");
  const result = await client.query<DraftRow>(
    `SELECT sale_invoice_id, doc_date::text, status, mode, amount::text, note, reference_no, upi_id, card_last4, card_network
     FROM receipts WHERE id = $1 AND company_id = $2 FOR UPDATE`,
    [id, companyId],
  );
  if (!result.rows[0]) throw new NotFoundException("Receipt not found");
  if (result.rows[0].status !== "draft") throw new BadRequestException("posted receipt cannot be changed");
  return result.rows[0];
}

function toReceipt(row: Record<string, unknown>): Receipt {
  return {
    id: String(row.id),
    saleInvoiceId: String(row.sale_invoice_id),
    saleInvoiceDocNo: (row.invoice_doc_no as string | null) ?? null,
    customerName: String(row.customer_name),
    status: row.status as Receipt["status"],
    docNo: (row.doc_no as string | null) ?? null,
    docDate: day(row.doc_date as Date | string),
    fy: (row.fy as string | null) ?? null,
    mode: row.mode as Receipt["mode"],
    amount: Number(row.amount),
    note: String(row.note),
    due: Number(row.due),
    ...detailsOf(row),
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

function money(value: unknown, field: string): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) throw new BadRequestException(`${field} must be greater than 0`);
  if (Math.abs(value * 100 - Math.round(value * 100)) > 1e-6) throw new BadRequestException(`${field} supports at most 2 decimal places`);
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
  if (!error || typeof error !== "object" || !("code" in error)) return error instanceof Error ? error : new Error("Receipt save failed");
  const pg = error as { code: string; message?: string };
  if (pg.code === "P0001" || pg.code === "23514" || pg.code === "23503" || pg.code === "23502") {
    return new BadRequestException(pg.message ?? "Invalid receipt");
  }
  return error instanceof Error ? error : new Error("Receipt save failed");
}
