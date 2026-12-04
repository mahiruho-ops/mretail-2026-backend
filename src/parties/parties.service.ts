import { BadRequestException, ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import { knownFields } from "../common/body";
import { assertGstinState, gstinValue } from "../common/gst";
import { isUuid, MembershipService } from "../company/membership.service";
import { Database } from "../db/database";

export type Party = {
  id: string;
  name: string;
  phone: string;
  address: string;
  stateCode: string | null;
  stateName: string | null;
  gstin: string | null;
  isCash?: boolean;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
};

export type PartyPage = {
  items: Party[];
  total: number;
  limit: number;
  offset: number;
};

type PartyRow = {
  id: string;
  name: string;
  phone: string;
  address: string;
  state_code: string | null;
  state_name: string | null;
  gstin: string | null;
  is_cash?: boolean;
  is_active: boolean;
  created_at: Date;
  updated_at: Date;
};

const partyFields = ["name", "phone", "address", "stateCode", "stateName", "gstin"];

type CurrentParty = { gstin: string | null; state_code: string | null };

const partyColumns = "id, name, phone, address, state_code, state_name, gstin, is_active, created_at, updated_at";

@Injectable()
export class CustomersService {
  constructor(
    private readonly database: Database,
    private readonly membership: MembershipService,
  ) {}

  list(userId: string, companyId: string, query: unknown): Promise<PartyPage> {
    return listParties(this.database, this.membership, "customers", userId, companyId, query, true);
  }

  get(userId: string, companyId: string, id: string): Promise<Party> {
    return getParty(this.database, this.membership, "customers", userId, companyId, id, true);
  }

  async create(userId: string, companyId: string, body: unknown): Promise<Party> {
    await this.membership.requireOwner(userId, companyId);
    const input = knownFields(objectBody(body), [...partyFields, "isCash"]);
    if ("isCash" in input) {
      throw new BadRequestException("isCash cannot be set");
    }
    const fields = partyInput(input, true);
    assertGstinState(fields.gstin, fields.stateCode);
    try {
      const result = await this.database.pool.query<PartyRow>(
        `INSERT INTO customers (company_id, name, phone, address, state_code, state_name, gstin)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         RETURNING ${partyColumns}, is_cash`,
        [companyId, fields.name, fields.phone, fields.address, fields.stateCode, fields.stateName, fields.gstin],
      );
      return toParty(result.rows[0], true);
    } catch (error) {
      throw mapPartyError(error, "customer");
    }
  }

  async update(userId: string, companyId: string, id: string, body: unknown): Promise<Party> {
    await this.membership.requireOwner(userId, companyId);
    if (!isUuid(id)) throw new BadRequestException("Invalid customer id");
    const input = knownFields(objectBody(body), [...partyFields, "isActive", "isCash"]);
    if ("isCash" in input) {
      throw new BadRequestException("isCash cannot be set");
    }
    const current = await this.database.pool.query<CurrentParty & { is_cash: boolean }>(
      "SELECT is_cash, gstin, state_code FROM customers WHERE id = $1 AND company_id = $2",
      [id, companyId],
    );
    if (!current.rows[0]) throw new NotFoundException("Customer not found");
    if (current.rows[0].is_cash && input.isActive === false) {
      throw new BadRequestException("cash customer stays active");
    }
    if (current.rows[0].is_cash && ["gstin", "stateCode", "stateName"].some((key) => key in input && input[key] !== null && input[key] !== "")) {
      throw new BadRequestException("cash customer has no GSTIN or state, so walk-in sales stay intra-state");
    }
    return updateParty(this.database, "customers", companyId, id, input, true, current.rows[0]);
  }
}

@Injectable()
export class SuppliersService {
  constructor(
    private readonly database: Database,
    private readonly membership: MembershipService,
  ) {}

  list(userId: string, companyId: string, query: unknown): Promise<PartyPage> {
    return listParties(this.database, this.membership, "suppliers", userId, companyId, query, false);
  }

  get(userId: string, companyId: string, id: string): Promise<Party> {
    return getParty(this.database, this.membership, "suppliers", userId, companyId, id, false);
  }

  async create(userId: string, companyId: string, body: unknown): Promise<Party> {
    await this.membership.requireOwner(userId, companyId);
    const fields = partyInput(knownFields(objectBody(body), partyFields), true);
    assertGstinState(fields.gstin, fields.stateCode);
    try {
      const result = await this.database.pool.query<PartyRow>(
        `INSERT INTO suppliers (company_id, name, phone, address, state_code, state_name, gstin)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         RETURNING ${partyColumns}`,
        [companyId, fields.name, fields.phone, fields.address, fields.stateCode, fields.stateName, fields.gstin],
      );
      return toParty(result.rows[0], false);
    } catch (error) {
      throw mapPartyError(error, "supplier");
    }
  }

  async update(userId: string, companyId: string, id: string, body: unknown): Promise<Party> {
    await this.membership.requireOwner(userId, companyId);
    if (!isUuid(id)) throw new BadRequestException("Invalid supplier id");
    const input = knownFields(objectBody(body), [...partyFields, "isActive"]);
    const existing = await this.database.pool.query<CurrentParty>(
      "SELECT gstin, state_code FROM suppliers WHERE id = $1 AND company_id = $2",
      [id, companyId],
    );
    if (!existing.rows[0]) throw new NotFoundException("Supplier not found");
    return updateParty(this.database, "suppliers", companyId, id, input, false, existing.rows[0]);
  }
}

async function listParties(
  database: Database,
  membership: MembershipService,
  table: "customers" | "suppliers",
  userId: string,
  companyId: string,
  query: unknown,
  cash: boolean,
): Promise<PartyPage> {
  await membership.requireMember(userId, companyId);
  const input = queryRecord(query);
  const limit = pageSize(input.limit, 50);
  const offset = pageOffset(input.offset);
  const values: unknown[] = [companyId];
  const where = ["company_id = $1"];
  if (typeof input.search === "string" && input.search.trim() !== "") {
    values.push(likePattern(input.search.trim()));
    where.push(`(name ILIKE $${values.length} ESCAPE '\\' OR phone ILIKE $${values.length} ESCAPE '\\' OR gstin ILIKE $${values.length} ESCAPE '\\')`);
  }
  addFlag(where, values, input.isActive, "isActive", "is_active");
  if (cash) addFlag(where, values, input.isCash, "isCash", "is_cash");
  const filter = where.join(" AND ");
  const selected = cash ? `${partyColumns}, is_cash` : partyColumns;
  const count = await database.pool.query<{ total: string }>(
    `SELECT count(*)::text AS total FROM ${table} WHERE ${filter}`,
    values,
  );
  values.push(limit, offset);
  const result = await database.pool.query<PartyRow>(
    `SELECT ${selected} FROM ${table}
     WHERE ${filter}
     ORDER BY name, id
     LIMIT $${values.length - 1} OFFSET $${values.length}`,
    values,
  );
  return {
    items: result.rows.map((row) => toParty(row, cash)),
    total: Number(count.rows[0].total),
    limit,
    offset,
  };
}

async function getParty(
  database: Database,
  membership: MembershipService,
  table: "customers" | "suppliers",
  userId: string,
  companyId: string,
  id: string,
  cash: boolean,
): Promise<Party> {
  await membership.requireMember(userId, companyId);
  if (!isUuid(id)) throw new BadRequestException(`Invalid ${cash ? "customer" : "supplier"} id`);
  const selected = cash ? `${partyColumns}, is_cash` : partyColumns;
  const result = await database.pool.query<PartyRow>(
    `SELECT ${selected} FROM ${table} WHERE id = $1 AND company_id = $2`,
    [id, companyId],
  );
  if (!result.rows[0]) throw new NotFoundException(`${cash ? "Customer" : "Supplier"} not found`);
  return toParty(result.rows[0], cash);
}

async function updateParty(
  database: Database,
  table: "customers" | "suppliers",
  companyId: string,
  id: string,
  input: Record<string, unknown>,
  cash: boolean,
  current: CurrentParty,
): Promise<Party> {
  assertGstinState(
    "gstin" in input ? gstin(input.gstin) : current.gstin?.trim() || null,
    "stateCode" in input ? stateCode(input.stateCode) : current.state_code?.trim() || null,
  );
  const sets: string[] = [];
  const values: unknown[] = [];
  const set = (column: string, value: unknown) => {
    values.push(value);
    sets.push(`${column} = $${values.length}`);
  };
  if ("name" in input) set("name", requiredText(input.name, "name"));
  if ("phone" in input) set("phone", optionalText(input.phone, "phone"));
  if ("address" in input) set("address", optionalText(input.address, "address"));
  if ("stateCode" in input) set("state_code", stateCode(input.stateCode));
  if ("stateName" in input) set("state_name", nullableText(input.stateName, "stateName"));
  if ("gstin" in input) set("gstin", gstin(input.gstin));
  if ("isActive" in input) set("is_active", flag(input.isActive, "isActive"));
  if (sets.length === 0) throw new BadRequestException("No fields to update");
  sets.push("updated_at = now()");
  values.push(id, companyId);
  const selected = cash ? `${partyColumns}, is_cash` : partyColumns;
  try {
    const result = await database.pool.query<PartyRow>(
      `UPDATE ${table} SET ${sets.join(", ")}
       WHERE id = $${values.length - 1} AND company_id = $${values.length}
       RETURNING ${selected}`,
      values,
    );
    if (!result.rows[0]) throw new NotFoundException(`${cash ? "Customer" : "Supplier"} not found`);
    return toParty(result.rows[0], cash);
  } catch (error) {
    if (error instanceof NotFoundException) throw error;
    throw mapPartyError(error, cash ? "customer" : "supplier");
  }
}

function toParty(row: PartyRow, cash: boolean): Party {
  return {
    id: row.id,
    name: row.name,
    phone: row.phone,
    address: row.address,
    stateCode: row.state_code?.trim() || null,
    stateName: row.state_name,
    gstin: row.gstin?.trim() || null,
    ...(cash ? { isCash: row.is_cash === true } : {}),
    isActive: row.is_active,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

type PartyFields = {
  name: string;
  phone: string;
  address: string;
  stateCode: string | null;
  stateName: string | null;
  gstin: string | null;
};

function partyInput(input: Record<string, unknown>, requireName: boolean): PartyFields {
  return {
    name: requireName ? requiredText(input.name, "name") : "",
    phone: "phone" in input ? optionalText(input.phone, "phone") : "",
    address: "address" in input ? optionalText(input.address, "address") : "",
    stateCode: "stateCode" in input ? stateCode(input.stateCode) : null,
    stateName: "stateName" in input ? nullableText(input.stateName, "stateName") : null,
    gstin: "gstin" in input ? gstin(input.gstin) : null,
  };
}

function queryRecord(query: unknown): Record<string, unknown> {
  if (!query || typeof query !== "object" || Array.isArray(query)) return {};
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

function optionalText(value: unknown, field: string): string {
  if (typeof value !== "string") throw new BadRequestException(`${field} must be a string`);
  return value.trim();
}

function nullableText(value: unknown, field: string): string | null {
  if (value === null) return null;
  const text = optionalText(value, field);
  return text === "" ? null : text;
}

function stateCode(value: unknown): string | null {
  if (value === null || value === "") return null;
  if (typeof value !== "string" || !/^[0-9]{2}$/.test(value)) {
    throw new BadRequestException("stateCode must be a 2-digit GST state code");
  }
  return value;
}

function gstin(value: unknown): string | null {
  if (value === null || value === "") return null;
  return gstinValue(value);
}

function flag(value: unknown, field: string): boolean {
  if (typeof value !== "boolean") throw new BadRequestException(`${field} must be true or false`);
  return value;
}

function addFlag(where: string[], values: unknown[], raw: unknown, field: string, column: string): void {
  if (raw === undefined || raw === "") return;
  if (raw !== "true" && raw !== "false") throw new BadRequestException(`${field} must be true or false`);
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

function mapPartyError(error: unknown, kind: string): Error {
  if (!error || typeof error !== "object" || !("code" in error)) {
    return error instanceof Error ? error : new Error("Save failed");
  }
  const pg = error as { code: string };
  if (pg.code === "23505") return new ConflictException(`A ${kind} with this gstin already exists`);
  return error instanceof Error ? error : new Error("Save failed");
}
