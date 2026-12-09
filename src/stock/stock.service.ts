import { BadRequestException, Injectable } from "@nestjs/common";
import { isUuid, MembershipService } from "../company/membership.service";
import { addDays, dateParam, shopToday, withinDays } from "../common/dates";
import { Database } from "../db/database";

export type ProductStock = {
  productId: string;
  name: string;
  sku: string;
  unitName: string;
  isActive: boolean;
  qtyOnHand: number;
  lotCount: number;
};

export type LotStock = {
  id: string;
  productId: string;
  productName: string;
  sku: string;
  unitName: string;
  batchNo: string | null;
  expiryDate: string | null;
  qtyOnHand: number;
  unitCost: number;
  mrp: number | null;
  hsn: string;
  gstPercent: number;
  expiryStatus: "expired" | "expiring_soon" | "valid";
  sourceType: "purchase_bill" | "opening_stock";
  sourceId: string;
  sourceDocNo: string;
  sourceDocDate: string;
};

@Injectable()
export class StockService {
  constructor(
    private readonly database: Database,
    private readonly membership: MembershipService,
  ) {}

  async products(userId: string, companyId: string, query: unknown) {
    await this.membership.requireMember(userId, companyId);
    const input = record(query);
    const limit = pageSize(input.limit);
    const offset = pageOffset(input.offset);
    const values: unknown[] = [companyId];
    const where = ["p.company_id = $1", "p.type = 'physical'"];
    if (typeof input.search === "string" && input.search.trim() !== "") {
      values.push(likePattern(input.search.trim()));
      where.push(`(p.name ILIKE $${values.length} ESCAPE '\\' OR p.sku ILIKE $${values.length} ESCAPE '\\')`);
    }
    addFlag(where, values, input.isActive, "isActive", "p.is_active");
    const having = inStockHaving(input.inStock);
    const grouped = `
      SELECT p.id, p.name, p.sku, u.name AS unit_name, p.is_active,
        COALESCE(SUM(l.qty_on_hand), 0)::text AS qty_on_hand,
        COUNT(l.id)::text AS lot_count
      FROM products p
      JOIN units u ON u.id = p.unit_id
      LEFT JOIN stock_lots l ON l.product_id = p.id AND l.company_id = p.company_id
      WHERE ${where.join(" AND ")}
      GROUP BY p.id, u.name
      ${having}
    `;
    const count = await this.database.pool.query<{ total: string }>(`SELECT count(*)::text AS total FROM (${grouped}) s`, values);
    values.push(limit, offset);
    const result = await this.database.pool.query(
      `${grouped} ORDER BY name, id LIMIT $${values.length - 1} OFFSET $${values.length}`,
      values,
    );
    return {
      items: result.rows.map((row) => ({
        productId: row.id as string,
        name: row.name as string,
        sku: row.sku as string,
        unitName: row.unit_name as string,
        isActive: row.is_active === true,
        qtyOnHand: Number(row.qty_on_hand),
        lotCount: Number(row.lot_count),
      })),
      total: Number(count.rows[0].total),
      limit,
      offset,
    };
  }

  async lots(userId: string, companyId: string, query: unknown) {
    await this.membership.requireMember(userId, companyId);
    const input = record(query);
    const limit = pageSize(input.limit);
    const offset = pageOffset(input.offset);
    const values: unknown[] = [companyId];
    const where = ["l.company_id = $1"];
    if (input.productId !== undefined && input.productId !== "") {
      if (typeof input.productId !== "string" || !isUuid(input.productId)) throw new BadRequestException("productId must be an id");
      values.push(input.productId);
      where.push(`l.product_id = $${values.length}`);
    }
    if (typeof input.search === "string" && input.search.trim() !== "") {
      values.push(likePattern(input.search.trim()));
      where.push(`(p.name ILIKE $${values.length} ESCAPE '\\' OR p.sku ILIKE $${values.length} ESCAPE '\\' OR l.batch_no ILIKE $${values.length} ESCAPE '\\')`);
    }
    if (input.sellableOn !== undefined && input.sellableOn !== "") {
      if (typeof input.sellableOn !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(input.sellableOn) || Number.isNaN(Date.parse(input.sellableOn))) {
        throw new BadRequestException("sellableOn must be a date");
      }
      values.push(input.sellableOn);
      where.push(`l.qty_on_hand > 0 AND (l.expiry_date IS NULL OR l.expiry_date >= $${values.length}::date)`);
    }
    const asOf = dateParam(input.asOfDate, "asOfDate") ?? shopToday();
    values.push(asOf, addDays(asOf, withinDays(input.expiringWithinDays)));
    const asOfParam = `$${values.length - 1}::date`;
    const soonParam = `$${values.length}::date`;
    const status = `CASE WHEN l.expiry_date < ${asOfParam} THEN 'expired' WHEN l.expiry_date <= ${soonParam} THEN 'expiring_soon' ELSE 'valid' END`;
    if (input.expiryStatus !== undefined && input.expiryStatus !== "") {
      if (input.expiryStatus !== "expired" && input.expiryStatus !== "expiring_soon" && input.expiryStatus !== "valid") {
        throw new BadRequestException("expiryStatus must be expired, expiring_soon, or valid");
      }
      values.push(input.expiryStatus);
      where.push(`${status} = $${values.length}`);
    }
    if (input.inStock === "true") where.push("l.qty_on_hand > 0");
    if (input.inStock === "false") where.push("l.qty_on_hand = 0");
    if (input.inStock !== undefined && input.inStock !== "" && input.inStock !== "true" && input.inStock !== "false") {
      throw new BadRequestException("inStock must be true or false");
    }
    const filter = where.join(" AND ");
    const from = `
      FROM stock_lots l
      JOIN products p ON p.id = l.product_id
      JOIN units u ON u.id = p.unit_id
      WHERE ${filter}
    `;
    const count = await this.database.pool.query<{ total: string }>(
      `SELECT count(*)::text AS total ${from} AND ${asOfParam} <= ${soonParam}`,
      values,
    );
    values.push(limit, offset);
    const result = await this.database.pool.query(
      `SELECT l.id, l.product_id, p.name AS product_name, p.sku, u.name AS unit_name, l.batch_no, l.expiry_date,
         l.qty_on_hand, l.unit_cost, l.mrp, l.hsn, l.gst_percent, ${status} AS expiry_status,
         CASE WHEN l.purchase_line_id IS NOT NULL THEN 'purchase_bill' ELSE 'opening_stock' END AS source_type,
         COALESCE(pb.id, os.id) AS source_id,
         COALESCE(pb.doc_no, os.doc_no) AS source_doc_no,
         COALESCE(pb.doc_date, os.doc_date) AS source_doc_date
       FROM stock_lots l
       JOIN products p ON p.id = l.product_id
       JOIN units u ON u.id = p.unit_id
       LEFT JOIN purchase_lines pl ON pl.id = l.purchase_line_id
       LEFT JOIN purchase_bills pb ON pb.id = pl.purchase_bill_id
       LEFT JOIN opening_stock_lines ol ON ol.id = l.opening_stock_line_id
       LEFT JOIN opening_stocks os ON os.id = ol.opening_stock_id
       WHERE ${filter}
       ORDER BY p.name, l.expiry_date ASC NULLS LAST, l.created_at, l.id
       LIMIT $${values.length - 1} OFFSET $${values.length}`,
      values,
    );
    return {
      items: result.rows.map((row) => ({
        id: row.id as string,
        productId: row.product_id as string,
        productName: row.product_name as string,
        sku: row.sku as string,
        unitName: row.unit_name as string,
        batchNo: (row.batch_no as string | null) ?? null,
        expiryDate: row.expiry_date ? day(row.expiry_date) : null,
        qtyOnHand: Number(row.qty_on_hand),
        unitCost: Number(row.unit_cost),
        mrp: row.mrp === null ? null : Number(row.mrp),
        hsn: row.hsn as string,
        gstPercent: Number(row.gst_percent),
        expiryStatus: row.expiry_status as "expired" | "expiring_soon" | "valid",
        sourceType: row.source_type as "purchase_bill" | "opening_stock",
        sourceId: row.source_id as string,
        sourceDocNo: row.source_doc_no as string,
        sourceDocDate: day(row.source_doc_date),
      })),
      total: Number(count.rows[0].total),
      limit,
      offset,
    };
  }
}

function inStockHaving(value: unknown): string {
  if (value === undefined || value === "") return "";
  if (value === "true") return "HAVING COALESCE(SUM(l.qty_on_hand), 0) > 0";
  if (value === "false") return "HAVING COALESCE(SUM(l.qty_on_hand), 0) = 0";
  throw new BadRequestException("inStock must be true or false");
}

function addFlag(where: string[], values: unknown[], raw: unknown, field: string, column: string): void {
  if (raw === undefined || raw === "") return;
  if (raw !== "true" && raw !== "false") throw new BadRequestException(`${field} must be true or false`);
  values.push(raw === "true");
  where.push(`${column} = $${values.length}`);
}

function likePattern(value: string): string {
  return `%${value.replace(/[\\%_]/g, (char) => `\\${char}`)}%`;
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

function day(value: Date | string): string {
  if (typeof value === "string") return value.slice(0, 10);
  return `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, "0")}-${String(value.getDate()).padStart(2, "0")}`;
}
