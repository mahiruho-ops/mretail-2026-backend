import { BadRequestException, ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import { knownFields } from "../common/body";
import { Database } from "../db/database";
import { isUuid, MembershipService } from "../company/membership.service";

export type Unit = {
  id: string;
  name: string;
  code: string;
  baseUnitId: string | null;
  factor: number;
  isActive: boolean;
};

type UnitRow = {
  id: string;
  name: string;
  code: string;
  base_unit_id: string | null;
  factor: string;
  is_active: boolean;
};

@Injectable()
export class UnitsService {
  constructor(
    private readonly database: Database,
    private readonly membership: MembershipService,
  ) {}

  async list(userId: string, companyId: string, query: unknown): Promise<Unit[]> {
    await this.membership.requireMember(userId, companyId);
    const input = query && typeof query === "object" ? (query as Record<string, unknown>) : {};
    const values: unknown[] = [companyId];
    const where = ["company_id = $1"];
    if (input.baseUnitId !== undefined && input.baseUnitId !== "") {
      values.push(baseUnit(input.baseUnitId));
      where.push(`(id = $${values.length} OR base_unit_id = $${values.length})`);
    }
    if (input.isActive !== undefined && input.isActive !== "") {
      if (input.isActive !== "true" && input.isActive !== "false") {
        throw new BadRequestException("isActive must be true or false");
      }
      values.push(input.isActive === "true");
      where.push(`is_active = $${values.length}`);
    }
    const result = await this.database.pool.query<UnitRow>(
      `SELECT id, name, code, base_unit_id, factor, is_active
       FROM units
       WHERE ${where.join(" AND ")}
       ORDER BY base_unit_id NULLS FIRST, name`,
      values,
    );
    return result.rows.map(toUnit);
  }

  async create(userId: string, companyId: string, body: unknown): Promise<Unit> {
    await this.membership.requireOwner(userId, companyId);
    const input = knownFields(objectBody(body), ["name", "code", "baseUnitId", "factor"]);
    const name = requiredText(input.name, "name");
    const code = unitCode(input.code);
    const baseUnitId = baseUnit(input.baseUnitId);
    const factor = baseUnitId ? derivedFactor(input.factor) : baseFactor(input.factor);

    try {
      const result = await this.database.pool.query<UnitRow>(
        `INSERT INTO units (company_id, name, code, base_unit_id, factor)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING id, name, code, base_unit_id, factor, is_active`,
        [companyId, name, code, baseUnitId, factor],
      );
      return toUnit(result.rows[0]);
    } catch (error) {
      throw mapUnitError(error);
    }
  }

  async update(userId: string, companyId: string, id: string, body: unknown): Promise<Unit> {
    await this.membership.requireOwner(userId, companyId);
    if (!isUuid(id)) {
      throw new BadRequestException("Invalid unit id");
    }
    const input = knownFields(objectBody(body), ["name", "code", "isActive", "baseUnitId", "factor"]);
    if ("factor" in input || "baseUnitId" in input) {
      throw new BadRequestException("factor and baseUnitId cannot change");
    }

    const sets: string[] = [];
    const values: unknown[] = [];
    const set = (column: string, value: unknown) => {
      values.push(value);
      sets.push(`${column} = $${values.length}`);
    };
    if ("name" in input) set("name", requiredText(input.name, "name"));
    if ("code" in input) set("code", unitCode(input.code));
    if ("isActive" in input) set("is_active", flag(input.isActive, "isActive"));
    if (sets.length === 0) {
      throw new BadRequestException("No fields to update");
    }

    values.push(id, companyId);
    try {
      const result = await this.database.pool.query<UnitRow>(
        `UPDATE units SET ${sets.join(", ")}
         WHERE id = $${values.length - 1} AND company_id = $${values.length}
         RETURNING id, name, code, base_unit_id, factor, is_active`,
        values,
      );
      if (!result.rows[0]) {
        throw new NotFoundException("Unit not found");
      }
      return toUnit(result.rows[0]);
    } catch (error) {
      if (error instanceof NotFoundException) throw error;
      throw mapUnitError(error);
    }
  }
}

function toUnit(row: UnitRow): Unit {
  return {
    id: row.id,
    name: row.name,
    code: row.code,
    baseUnitId: row.base_unit_id,
    factor: Number(row.factor),
    isActive: row.is_active,
  };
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

function unitCode(value: unknown): string {
  const code = requiredText(value, "code").toUpperCase();
  if (!/^[A-Z0-9]+$/.test(code)) {
    throw new BadRequestException("code must be letters and digits");
  }
  return code;
}

function baseUnit(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)) {
    throw new BadRequestException("baseUnitId must be a unit id");
  }
  return value;
}

function baseFactor(value: unknown): number {
  if (value === undefined) return 1;
  if (value !== 1) {
    throw new BadRequestException("a base unit factor must be 1");
  }
  return 1;
}

function derivedFactor(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    throw new BadRequestException("factor must be a number greater than 0");
  }
  const scaled = value * 1000;
  if (Math.abs(scaled - Math.round(scaled)) > 1e-6) {
    throw new BadRequestException("factor supports at most 3 decimal places");
  }
  return value;
}

function flag(value: unknown, field: string): boolean {
  if (typeof value !== "boolean") {
    throw new BadRequestException(`${field} must be true or false`);
  }
  return value;
}

function mapUnitError(error: unknown): Error {
  if (!error || typeof error !== "object" || !("code" in error)) {
    return error instanceof Error ? error : new Error("Unit save failed");
  }
  const pg = error as { code: string; constraint?: string; message?: string };
  if (pg.code === "23505") {
    const field = pg.constraint?.includes("code") ? "code" : "name";
    return new ConflictException(`A unit with this ${field} already exists`);
  }
  if (pg.code === "P0001" || pg.code === "23503") {
    return new BadRequestException(pg.message ?? "Invalid unit");
  }
  return error instanceof Error ? error : new Error("Unit save failed");
}
