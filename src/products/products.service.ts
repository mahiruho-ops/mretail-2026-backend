import { BadRequestException, ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import { knownFields } from "../common/body";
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
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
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
  is_active: boolean;
  created_at: Date;
  updated_at: Date;
};

const productFields = ["type", "name", "sku", "unitId", "hsn", "gstPercent", "trackBatch", "trackExpiry"];

const columns = `id, type, name, sku, unit_id, hsn, gst_percent, track_batch, track_expiry, is_active, created_at, updated_at`;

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
    const values: unknown[] = [companyId];
    const where = ["company_id = $1"];

    if (typeof input.search === "string" && input.search.trim() !== "") {
      values.push(likePattern(input.search.trim()));
      where.push(`(name ILIKE $${values.length} ESCAPE '\\' OR sku ILIKE $${values.length} ESCAPE '\\')`);
    }
    if ("type" in input && input.type !== undefined && input.type !== "") {
      values.push(productType(input.type));
      where.push(`type = $${values.length}`);
    }
    addFlag(where, values, input.isActive, "isActive", "is_active");
    addFlag(where, values, input.trackBatch, "trackBatch", "track_batch");
    addFlag(where, values, input.trackExpiry, "trackExpiry", "track_expiry");

    const filter = where.join(" AND ");
    const count = await this.database.pool.query<{ total: string }>(
      `SELECT count(*)::text AS total FROM products WHERE ${filter}`,
      values,
    );
    values.push(limit, offset);
    const result = await this.database.pool.query<ProductRow>(
      `SELECT ${columns} FROM products
       WHERE ${filter}
       ORDER BY name, id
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

  async get(userId: string, companyId: string, id: string): Promise<Product> {
    await this.membership.requireMember(userId, companyId);
    if (!isUuid(id)) {
      throw new BadRequestException("Invalid product id");
    }
    const result = await this.database.pool.query<ProductRow>(
      `SELECT ${columns} FROM products WHERE id = $1 AND company_id = $2`,
      [id, companyId],
    );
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

    try {
      const result = await this.database.pool.query<ProductRow>(
        `INSERT INTO products (company_id, type, name, sku, unit_id, hsn, gst_percent, track_batch, track_expiry)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         RETURNING ${columns}`,
        [companyId, type, name, sku, unitId, hsn, gstPercent, trackBatch, trackExpiry],
      );
      return toProduct(result.rows[0]);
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
      return toProduct(result.rows[0]);
    } catch (error) {
      if (error instanceof NotFoundException) throw error;
      throw mapProductError(error);
    }
  }
}

function toProduct(row: ProductRow): Product {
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
    isActive: row.is_active,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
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
