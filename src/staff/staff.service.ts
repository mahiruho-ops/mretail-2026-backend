import { BadRequestException, ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import { knownFields } from "../common/body";
import { isUuid, MembershipService } from "../company/membership.service";
import { Database } from "../db/database";

export type Staff = {
  id: string;
  name: string;
  phone: string;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
};

type StaffRow = {
  id: string;
  name: string;
  phone: string;
  is_active: boolean;
  created_at: Date;
  updated_at: Date;
};

const columns = "id, name, phone, is_active, created_at, updated_at";

@Injectable()
export class StaffService {
  constructor(
    private readonly database: Database,
    private readonly membership: MembershipService,
  ) {}

  async list(userId: string, companyId: string, query: unknown) {
    await this.membership.requireMember(userId, companyId);
    const input = queryRecord(query);
    const limit = pageSize(input.limit);
    const offset = pageOffset(input.offset);
    const values: unknown[] = [companyId];
    const where = ["company_id = $1"];
    if (typeof input.search === "string" && input.search.trim() !== "") {
      values.push(likePattern(input.search.trim()));
      where.push(`(name ILIKE $${values.length} ESCAPE '\\' OR phone ILIKE $${values.length} ESCAPE '\\')`);
    }
    if (input.isActive !== undefined && input.isActive !== "") {
      if (input.isActive !== "true" && input.isActive !== "false") throw new BadRequestException("isActive must be true or false");
      values.push(input.isActive === "true");
      where.push(`is_active = $${values.length}`);
    }
    const filter = where.join(" AND ");
    const count = await this.database.pool.query<{ total: string }>(`SELECT count(*)::text AS total FROM staff WHERE ${filter}`, values);
    values.push(limit, offset);
    const result = await this.database.pool.query<StaffRow>(
      `SELECT ${columns} FROM staff WHERE ${filter}
       ORDER BY name, id
       LIMIT $${values.length - 1} OFFSET $${values.length}`,
      values,
    );
    return { items: result.rows.map(toStaff), total: Number(count.rows[0].total), limit, offset };
  }

  async get(userId: string, companyId: string, id: string): Promise<Staff> {
    await this.membership.requireMember(userId, companyId);
    if (!isUuid(id)) throw new BadRequestException("Invalid staff id");
    const result = await this.database.pool.query<StaffRow>(`SELECT ${columns} FROM staff WHERE id = $1 AND company_id = $2`, [id, companyId]);
    if (!result.rows[0]) throw new NotFoundException("Staff not found");
    return toStaff(result.rows[0]);
  }

  async create(userId: string, companyId: string, body: unknown): Promise<Staff> {
    await this.membership.requireOwner(userId, companyId);
    const input = knownFields(objectBody(body), ["name", "phone", "isActive"]);
    const name = requiredText(input.name, "name");
    const phone = "phone" in input ? text(input.phone, "phone") : "";
    const isActive = "isActive" in input ? activeFlag(input.isActive) : true;
    try {
      const result = await this.database.pool.query<StaffRow>(
        `INSERT INTO staff (company_id, name, phone, is_active) VALUES ($1, $2, $3, $4) RETURNING ${columns}`,
        [companyId, name, phone, isActive],
      );
      return toStaff(result.rows[0]);
    } catch (error) {
      throw mapError(error);
    }
  }

  async update(userId: string, companyId: string, id: string, body: unknown): Promise<Staff> {
    await this.membership.requireOwner(userId, companyId);
    if (!isUuid(id)) throw new BadRequestException("Invalid staff id");
    const input = knownFields(objectBody(body), ["name", "phone", "isActive"]);
    const sets: string[] = [];
    const values: unknown[] = [];
    const set = (column: string, value: unknown) => {
      values.push(value);
      sets.push(`${column} = $${values.length}`);
    };
    if ("name" in input) set("name", requiredText(input.name, "name"));
    if ("phone" in input) set("phone", text(input.phone, "phone"));
    if ("isActive" in input) set("is_active", activeFlag(input.isActive));
    if (sets.length === 0) throw new BadRequestException("No fields to update");
    sets.push("updated_at = now()");
    values.push(id, companyId);
    try {
      const result = await this.database.pool.query<StaffRow>(
        `UPDATE staff SET ${sets.join(", ")}
         WHERE id = $${values.length - 1} AND company_id = $${values.length}
         RETURNING ${columns}`,
        values,
      );
      if (!result.rows[0]) throw new NotFoundException("Staff not found");
      return toStaff(result.rows[0]);
    } catch (error) {
      throw mapError(error);
    }
  }
}

function toStaff(row: StaffRow): Staff {
  return {
    id: row.id,
    name: row.name,
    phone: row.phone,
    isActive: row.is_active,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

function queryRecord(query: unknown): Record<string, unknown> {
  if (!query || typeof query !== "object" || Array.isArray(query)) return {};
  return query as Record<string, unknown>;
}

function objectBody(body: unknown): Record<string, unknown> {
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new BadRequestException("Expected an object");
  return body as Record<string, unknown>;
}

function requiredText(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim() === "") throw new BadRequestException(`${field} is required`);
  return value.trim();
}

function text(value: unknown, field: string): string {
  if (typeof value !== "string") throw new BadRequestException(`${field} must be a string`);
  return value.trim();
}

function activeFlag(value: unknown): boolean {
  if (typeof value !== "boolean") throw new BadRequestException("isActive must be true or false");
  return value;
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

function likePattern(value: string): string {
  return `%${value.replace(/[\\%_]/g, (char) => `\\${char}`)}%`;
}

function mapError(error: unknown): Error {
  if (error instanceof BadRequestException || error instanceof NotFoundException) return error;
  if (error && typeof error === "object" && "code" in error && (error as { code: string }).code === "23505") {
    return new ConflictException("An active staff member with this name already exists");
  }
  return error instanceof Error ? error : new Error("Staff save failed");
}
