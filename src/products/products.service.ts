import { BadRequestException, ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import { knownFields } from "../common/body";
import { addDays, dateParam, shopToday, withinDays } from "../common/dates";
import { hsnValue } from "../common/gst";
import { isUuid, MembershipService } from "../company/membership.service";
import { Database } from "../db/database";

export type Product = {
  id: string;
  type: "physical" | "service";
  name: string;
  sku: string;
  unitId: string;
  hsn: string;
  gstPercent: number;
  trackBatch: boolean;
  trackExpiry: boolean;
  servicePrice: number | null;
  nextLotMrp: number | null;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
  usedOnDocs: boolean;
  qtyOnHand: number | null;
  sellableQty: number | null;
  lotCount: number | null;
  hasExpiredLot: boolean | null;
  hasExpiringSoonLot: boolean | null;
};

export type ProductPage = {
  items: Product[];
  total: number;
  limit: number;
  offset: number;
};

type ProductRow = {
  id: string;
  type: "physical" | "service";
  name: string;
  sku: string;
  unit_id: string;
  hsn: string;
  gst_percent: string;
  track_batch: boolean;
  track_expiry: boolean;
  service_price: string | null;
  next_lot_mrp: string | null;
  is_active: boolean;
  created_at: Date;
  updated_at: Date;
  used: boolean;
  qty_on_hand: string;
  sellable_qty: string;
  lot_count: string;
  has_expired_lot: boolean | null;
  has_expiring_soon_lot: boolean | null;
};

const productFields = ["type", "name", "sku", "unitId", "hsn", "gstPercent", "trackBatch", "trackExpiry", "servicePrice"];

const columns = `id, type, name, sku, unit_id, hsn, gst_percent, track_batch, track_expiry, service_price, is_active, created_at, updated_at`;

// $1 company, $2 the day stock is judged on, $3 the last day that counts as expiring soon.
// next_lot_mrp follows the same FIFO order a sale uses to pick lots, per base unit.
const readFrom = `
  SELECT p.id, p.type, p.name, p.sku, p.unit_id, p.hsn, p.gst_percent, p.track_batch, p.track_expiry, p.service_price,
    p.is_active, p.created_at, p.updated_at,
    (
      SELECT sl2.mrp
      FROM stock_lots sl2
      WHERE sl2.company_id = p.company_id AND sl2.product_id = p.id AND sl2.qty_on_hand > 0
        AND (sl2.expiry_date IS NULL OR sl2.expiry_date >= $2::date)
      ORDER BY sl2.expiry_date ASC NULLS LAST, sl2.created_at ASC, sl2.id ASC
      LIMIT 1
    ) AS next_lot_mrp,
    EXISTS (SELECT 1 FROM opening_stock_lines WHERE product_id = p.id)
      OR EXISTS (SELECT 1 FROM purchase_lines WHERE product_id = p.id)
      OR EXISTS (SELECT 1 FROM sale_lines WHERE product_id = p.id) AS used,
    s.qty_on_hand, s.sellable_qty, s.lot_count, s.has_expired_lot, s.has_expiring_soon_lot
  FROM products p
  CROSS JOIN LATERAL (
    SELECT COALESCE(SUM(l.qty_on_hand), 0)::text AS qty_on_hand,
      COALESCE(SUM(l.qty_on_hand) FILTER (WHERE l.expiry_date IS NULL OR l.expiry_date >= $2::date), 0)::text AS sellable_qty,
      COUNT(l.id)::text AS lot_count,
      COALESCE(bool_or(l.qty_on_hand > 0 AND l.expiry_date < $2::date), false) AS has_expired_lot,
      COALESCE(bool_or(l.qty_on_hand > 0 AND l.expiry_date >= $2::date AND l.expiry_date <= $3::date), false) AS has_expiring_soon_lot
    FROM stock_lots l WHERE l.product_id = p.id
  ) s`;

@Injectable()
export class ProductsService {
  constructor(
    private readonly database: Database,
    private readonly membership: MembershipService,
  ) {}

  async list(userId: string, companyId: string, query: unknown): Promise<ProductPage> {
    await this.membership.requireMember(userId, companyId);
    const input = queryRecord(query);
    const limit = pageSize(input.limit, 50);
    const offset = pageOffset(input.offset);
    const values: unknown[] = [companyId, ...stockWindow(input)];
    const where = ["p.company_id = $1"];

    if (typeof input.search === "string" && input.search.trim() !== "") {
      values.push(likePattern(input.search.trim()));
      where.push(`(p.name ILIKE $${values.length} ESCAPE '\\' OR p.sku ILIKE $${values.length} ESCAPE '\\' OR p.hsn ILIKE $${values.length} ESCAPE '\\')`);
    }
    if ("type" in input && input.type !== undefined && input.type !== "") {
      values.push(productType(input.type));
      where.push(`p.type = $${values.length}`);
    }
    if (input.gstPercent !== undefined && input.gstPercent !== "") {
      values.push(gstPercentOf(Number(input.gstPercent)));
      where.push(`p.gst_percent = $${values.length}`);
    }
    addFlag(where, values, input.isActive, "isActive", "p.is_active");
    addFlag(where, values, input.trackBatch, "trackBatch", "p.track_batch");
    addFlag(where, values, input.trackExpiry, "trackExpiry", "p.track_expiry");

    const filter = where.join(" AND ");
    const count = await this.database.pool.query<{ total: string }>(
      `SELECT count(*)::text AS total FROM (${readFrom} WHERE ${filter}) counted`,
      values,
    );
    values.push(limit, offset);
    const result = await this.database.pool.query<ProductRow>(
      `${readFrom}
       WHERE ${filter}
       ORDER BY p.name, p.id
       LIMIT $${values.length - 1} OFFSET $${values.length}`,
      values,
    );
    return {
      items: result.rows.map(toProduct),
      total: Number(count.rows[0].total),
      limit,
      offset,
    };
  }

  async get(userId: string, companyId: string, id: string, query: unknown = {}): Promise<Product> {
    await this.membership.requireMember(userId, companyId);
    if (!isUuid(id)) {
      throw new BadRequestException("Invalid product id");
    }
    return this.read(companyId, id, queryRecord(query));
  }

  private async read(companyId: string, id: string, input: Record<string, unknown> = {}): Promise<Product> {
    const result = await this.database.pool.query<ProductRow>(`${readFrom} WHERE p.company_id = $1 AND p.id = $4`, [
      companyId,
      ...stockWindow(input),
      id,
    ]);
    if (!result.rows[0]) {
      throw new NotFoundException("Product not found");
    }
    return toProduct(result.rows[0]);
  }

  async create(userId: string, companyId: string, body: unknown): Promise<Product> {
    await this.membership.requireOwner(userId, companyId);
    const input = knownFields(objectBody(body), productFields);
    const type = productType(input.type);
    const name = requiredText(input.name, "name");
    const sku = requiredText(input.sku, "sku");
    const unitId = unitIdOf(input.unitId);
    const hsn = hsnValue(input.hsn);
    const gstPercent = gstPercentOf(input.gstPercent);
    const trackBatch = "trackBatch" in input ? flag(input.trackBatch, "trackBatch") : false;
    const trackExpiry = "trackExpiry" in input ? flag(input.trackExpiry, "trackExpiry") : false;
    assertServiceFlags(type, trackBatch, trackExpiry);
    const servicePrice = "servicePrice" in input ? servicePriceOf(input.servicePrice) : null;
    assertServicePrice(type, servicePrice);

    try {
      const result = await this.database.pool.query<ProductRow>(
        `INSERT INTO products (company_id, type, name, sku, unit_id, hsn, gst_percent, track_batch, track_expiry, service_price)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
         RETURNING ${columns}`,
        [companyId, type, name, sku, unitId, hsn, gstPercent, trackBatch, trackExpiry, servicePrice],
      );
      return this.read(companyId, result.rows[0].id);
    } catch (error) {
      throw mapProductError(error);
    }
  }

  async update(userId: string, companyId: string, id: string, body: unknown): Promise<Product> {
    await this.membership.requireOwner(userId, companyId);
    if (!isUuid(id)) {
      throw new BadRequestException("Invalid product id");
    }
    const input = knownFields(objectBody(body), [...productFields, "isActive"]);
    const current = await this.database.pool.query<{
      type: "physical" | "service";
      unit_id: string;
      track_batch: boolean;
      track_expiry: boolean;
      used: boolean;
    }>(
      `SELECT type, unit_id, track_batch, track_expiry,
         EXISTS (SELECT 1 FROM opening_stock_lines WHERE product_id = p.id)
         OR EXISTS (SELECT 1 FROM purchase_lines WHERE product_id = p.id)
         OR EXISTS (SELECT 1 FROM sale_lines WHERE product_id = p.id) AS used
       FROM products p WHERE id = $1 AND company_id = $2`,
      [id, companyId],
    );
    if (!current.rows[0]) {
      throw new NotFoundException("Product not found");
    }

    const sets: string[] = [];
    const values: unknown[] = [];
    const set = (column: string, value: unknown) => {
      values.push(value);
      sets.push(`${column} = $${values.length}`);
    };
    const nextType = "type" in input ? productType(input.type) : current.rows[0].type;
    const nextBatch = "trackBatch" in input ? flag(input.trackBatch, "trackBatch") : current.rows[0].track_batch;
    const nextExpiry = "trackExpiry" in input ? flag(input.trackExpiry, "trackExpiry") : current.rows[0].track_expiry;
    assertServiceFlags(nextType, nextBatch, nextExpiry);
    const nextUnit = "unitId" in input ? unitIdOf(input.unitId) : current.rows[0].unit_id;
    if (current.rows[0].used) {
      if (nextType !== current.rows[0].type) throw new BadRequestException("type cannot change once the product is on a document");
      if (nextUnit !== current.rows[0].unit_id) throw new BadRequestException("unit cannot change once the product is on a document");
      if (nextBatch && !current.rows[0].track_batch) throw new BadRequestException("batch tracking cannot be turned on once the product is on a document");
      if (nextExpiry && !current.rows[0].track_expiry) throw new BadRequestException("expiry tracking cannot be turned on once the product is on a document");
    }

    if ("type" in input) set("type", nextType);
    if ("name" in input) set("name", requiredText(input.name, "name"));
    if ("sku" in input) set("sku", requiredText(input.sku, "sku"));
    if ("unitId" in input) set("unit_id", nextUnit);
    if ("hsn" in input) set("hsn", hsnValue(input.hsn));
    if ("gstPercent" in input) set("gst_percent", gstPercentOf(input.gstPercent));
    if ("trackBatch" in input || ("type" in input && nextType === "service")) set("track_batch", nextBatch);
    if ("trackExpiry" in input || ("type" in input && nextType === "service")) set("track_expiry", nextExpiry);
    if ("isActive" in input) set("is_active", flag(input.isActive, "isActive"));
    if ("servicePrice" in input) {
      const servicePrice = servicePriceOf(input.servicePrice);
      assertServicePrice(nextType, servicePrice);
      set("service_price", servicePrice);
    } else if ("type" in input && nextType === "physical") {
      set("service_price", null);
    }
    if (sets.length === 0) {
      throw new BadRequestException("No fields to update");
    }

    sets.push("updated_at = now()");
    values.push(id, companyId);
    try {
      const result = await this.database.pool.query<ProductRow>(
        `UPDATE products SET ${sets.join(", ")}
         WHERE id = $${values.length - 1} AND company_id = $${values.length}
         RETURNING ${columns}`,
        values,
      );
      if (!result.rows[0]) {
        throw new NotFoundException("Product not found");
      }
      return this.read(companyId, id);
    } catch (error) {
      if (error instanceof NotFoundException) throw error;
      throw mapProductError(error);
    }
  }
}

function toProduct(row: ProductRow): Product {
  const physical = row.type === "physical";
  return {
    id: row.id,
    type: row.type,
    name: row.name,
    sku: row.sku,
    unitId: row.unit_id,
    hsn: row.hsn,
    gstPercent: Number(row.gst_percent),
    trackBatch: row.track_batch,
    trackExpiry: row.track_expiry,
    servicePrice: row.service_price === null ? null : Number(row.service_price),
    nextLotMrp: physical && row.next_lot_mrp !== null ? Number(row.next_lot_mrp) : null,
    isActive: row.is_active,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
    usedOnDocs: row.used,
    qtyOnHand: physical ? Number(row.qty_on_hand) : null,
    sellableQty: physical ? Number(row.sellable_qty) : null,
    lotCount: physical ? Number(row.lot_count) : null,
    hasExpiredLot: physical ? row.has_expired_lot === true : null,
    hasExpiringSoonLot: physical ? row.has_expiring_soon_lot === true : null,
  };
}

function stockWindow(input: Record<string, unknown>): [string, string] {
  const asOf = dateParam(input.asOfDate, "asOfDate") ?? shopToday();
  return [asOf, addDays(asOf, withinDays(input.expiringWithinDays))];
}

function queryRecord(query: unknown): Record<string, unknown> {
  if (!query || typeof query !== "object" || Array.isArray(query)) {
    return {};
  }
  return query as Record<string, unknown>;
}

function objectBody(body: unknown): Record<string, unknown> {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new BadRequestException("Expected an object");
  }
  return body as Record<string, unknown>;
}

function requiredText(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw new BadRequestException(`${field} is required`);
  }
  return value.trim();
}

function productType(value: unknown): "physical" | "service" {
  if (value !== "physical" && value !== "service") {
    throw new BadRequestException("type must be physical or service");
  }
  return value;
}

function unitIdOf(value: unknown): string {
  if (typeof value !== "string" || !isUuid(value)) {
    throw new BadRequestException("unitId must be a unit id");
  }
  return value;
}

function gstPercentOf(value: unknown): number {
  if (value !== 0 && value !== 5 && value !== 12 && value !== 18 && value !== 28) {
    throw new BadRequestException("gstPercent must be 0, 5, 12, 18, or 28");
  }
  return value;
}

function flag(value: unknown, field: string): boolean {
  if (typeof value !== "boolean") {
    throw new BadRequestException(`${field} must be true or false`);
  }
  return value;
}

function assertServiceFlags(type: "physical" | "service", trackBatch: boolean, trackExpiry: boolean): void {
  if (type === "service" && (trackBatch || trackExpiry)) {
    throw new BadRequestException("a service cannot track batch or expiry");
  }
}

function servicePriceOf(value: unknown): number | null {
  if (value === null) return null;
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    throw new BadRequestException("servicePrice must be zero or greater");
  }
  if (Math.abs(value * 100 - Math.round(value * 100)) > 1e-6) {
    throw new BadRequestException("servicePrice supports at most 2 decimal places");
  }
  return value;
}

function assertServicePrice(type: "physical" | "service", servicePrice: number | null): void {
  if (type === "physical" && servicePrice !== null) {
    throw new BadRequestException("servicePrice is only allowed on service products");
  }
}

function addFlag(where: string[], values: unknown[], raw: unknown, field: string, column: string): void {
  if (raw === undefined || raw === "") return;
  if (raw !== "true" && raw !== "false") {
    throw new BadRequestException(`${field} must be true or false`);
  }
  values.push(raw === "true");
  where.push(`${column} = $${values.length}`);
}

function pageSize(value: unknown, fallback: number): number {
  if (value === undefined || value === "") return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 100) {
    throw new BadRequestException("limit must be an integer from 1 to 100");
  }
  return parsed;
}

function pageOffset(value: unknown): number {
  if (value === undefined || value === "") return 0;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 0) {
    throw new BadRequestException("offset must be an integer of 0 or more");
  }
  return parsed;
}

function likePattern(value: string): string {
  return `%${value.replace(/[\\%_]/g, (char) => `\\${char}`)}%`;
}

function mapProductError(error: unknown): Error {
  if (!error || typeof error !== "object" || !("code" in error)) {
    return error instanceof Error ? error : new Error("Product save failed");
  }
  const pg = error as { code: string; constraint?: string; message?: string };
  if (pg.code === "23505") {
    return new ConflictException("A product with this sku already exists");
  }
  if (pg.code === "23514") {
    return new BadRequestException("a service cannot track batch or expiry");
  }
  if (pg.code === "P0001" || pg.code === "23503") {
    return new BadRequestException(pg.message ?? "Invalid product");
  }
  return error instanceof Error ? error : new Error("Product save failed");
}
