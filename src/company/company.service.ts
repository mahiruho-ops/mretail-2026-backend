import { BadRequestException, ConflictException, Injectable } from "@nestjs/common";
import { knownFields } from "../common/body";
import { assertGstinState, gstinValue } from "../common/gst";
import { Database } from "../db/database";
import { MembershipService } from "./membership.service";

const companyFields = ["legalName", "address", "stateCode", "stateName", "gstin", "phone", "retailTaxMode", "wholesaleTaxMode"];

export type Company = {
  id: string;
  role: string;
  legalName: string;
  address: string;
  stateCode: string;
  stateName: string;
  gstin: string;
  phone: string;
  retailTaxMode: "inclusive" | "exclusive";
  wholesaleTaxMode: "inclusive" | "exclusive";
  updatedAt: string;
};

type CompanyRow = {
  id: string;
  role: string;
  legal_name: string;
  address: string;
  state_code: string;
  state_name: string;
  gstin: string;
  phone: string;
  retail_tax_mode: "inclusive" | "exclusive";
  wholesale_tax_mode: "inclusive" | "exclusive";
  updated_at: Date;
};

@Injectable()
export class CompanyService {
  constructor(
    private readonly database: Database,
    private readonly membership: MembershipService,
  ) {}

  async list(userId: string): Promise<Company[]> {
    const result = await this.database.pool.query<CompanyRow>(
      `SELECT c.*, m.role
       FROM company c
       JOIN company_members m ON m.company_id = c.id
       WHERE m.user_id = $1
       ORDER BY c.legal_name, c.id`,
      [userId],
    );
    return result.rows.map(toCompany);
  }

  async get(userId: string, companyId: string): Promise<Company> {
    await this.membership.requireMember(userId, companyId);
    const result = await this.database.pool.query<CompanyRow>(
      `SELECT c.*, m.role
       FROM company c
       JOIN company_members m ON m.company_id = c.id
       WHERE c.id = $1 AND m.user_id = $2`,
      [companyId, userId],
    );
    return toCompany(result.rows[0]);
  }

  async create(userId: string, body: unknown): Promise<Company> {
    const input = knownFields(objectBody(body), companyFields);
    const legalName = requiredText(input.legalName, "legalName");
    const address = "address" in input ? optionalText(input.address, "address") : "";
    const code = stateCode(input.stateCode);
    const stateName = requiredText(input.stateName, "stateName");
    const gstin = gstinValue(input.gstin);
    assertGstinState(gstin, code);
    const phone = "phone" in input ? optionalText(input.phone, "phone") : "";
    const retailTaxMode = "retailTaxMode" in input ? taxMode(input.retailTaxMode, "retailTaxMode") : "inclusive";
    const wholesaleTaxMode = "wholesaleTaxMode" in input ? taxMode(input.wholesaleTaxMode, "wholesaleTaxMode") : "exclusive";

    const client = await this.database.pool.connect();
    try {
      await client.query("BEGIN");
      const inserted = await client.query<CompanyRow>(
        `INSERT INTO company (
           legal_name, address, state_code, state_name, gstin, phone, retail_tax_mode, wholesale_tax_mode
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         RETURNING *`,
        [legalName, address, code, stateName, gstin, phone, retailTaxMode, wholesaleTaxMode],
      );
      const companyId = inserted.rows[0].id;
      await client.query(
        "INSERT INTO company_members (company_id, user_id, role) VALUES ($1, $2, 'owner')",
        [companyId, userId],
      );
      await client.query(
        `INSERT INTO units (company_id, name, code, factor) VALUES
           ($1, 'piece', 'PCS', 1),
           ($1, 'kg', 'KG', 1),
           ($1, 'ltr', 'LTR', 1)`,
        [companyId],
      );
      await client.query(
        "INSERT INTO customers (company_id, name, is_cash) VALUES ($1, 'Cash', true)",
        [companyId],
      );
      await client.query("COMMIT");
      return toCompany({ ...inserted.rows[0], role: "owner" });
    } catch (error) {
      await client.query("ROLLBACK");
      throw mapCompanyError(error);
    } finally {
      client.release();
    }
  }

  async update(userId: string, companyId: string, body: unknown): Promise<Company> {
    await this.membership.requireOwner(userId, companyId);
    const input = knownFields(objectBody(body), companyFields);
    const sets: string[] = [];
    const values: unknown[] = [];
    const set = (column: string, value: unknown) => {
      values.push(value);
      sets.push(`${column} = $${values.length}`);
    };

    if ("legalName" in input) set("legal_name", requiredText(input.legalName, "legalName"));
    if ("address" in input) set("address", optionalText(input.address, "address"));
    if ("stateCode" in input) set("state_code", stateCode(input.stateCode));
    if ("stateName" in input) set("state_name", requiredText(input.stateName, "stateName"));
    if ("gstin" in input) set("gstin", gstinValue(input.gstin));
    if ("phone" in input) set("phone", optionalText(input.phone, "phone"));
    if ("retailTaxMode" in input) set("retail_tax_mode", taxMode(input.retailTaxMode, "retailTaxMode"));
    if ("wholesaleTaxMode" in input) set("wholesale_tax_mode", taxMode(input.wholesaleTaxMode, "wholesaleTaxMode"));
    if (sets.length === 0) {
      throw new BadRequestException("No fields to update");
    }
    if ("gstin" in input || "stateCode" in input) {
      const current = await this.database.pool.query<{ gstin: string; state_code: string }>(
        "SELECT gstin, state_code FROM company WHERE id = $1",
        [companyId],
      );
      assertGstinState(
        "gstin" in input ? gstinValue(input.gstin) : current.rows[0].gstin.trim(),
        "stateCode" in input ? stateCode(input.stateCode) : current.rows[0].state_code,
      );
    }

    sets.push("updated_at = now()");
    values.push(companyId);
    try {
      const result = await this.database.pool.query<CompanyRow>(
        `UPDATE company SET ${sets.join(", ")} WHERE id = $${values.length} RETURNING *`,
        values,
      );
      return toCompany({ ...result.rows[0], role: "owner" });
    } catch (error) {
      throw mapCompanyError(error);
    }
  }
}

function toCompany(row: CompanyRow): Company {
  return {
    id: row.id,
    role: row.role,
    legalName: row.legal_name,
    address: row.address,
    stateCode: row.state_code.trim(),
    stateName: row.state_name,
    gstin: row.gstin.trim(),
    phone: row.phone,
    retailTaxMode: row.retail_tax_mode,
    wholesaleTaxMode: row.wholesale_tax_mode,
    updatedAt: row.updated_at.toISOString(),
  };
}

function mapCompanyError(error: unknown): Error {
  if (!error || typeof error !== "object" || !("code" in error)) {
    return error instanceof Error ? error : new Error("Company save failed");
  }
  const pg = error as { code: string; constraint?: string };
  if (pg.code === "23505" && pg.constraint === "company_gstin_key") {
    return new ConflictException("A company with this gstin already exists");
  }
  return error instanceof Error ? error : new Error("Company save failed");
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
  if (typeof value !== "string") {
    throw new BadRequestException(`${field} must be a string`);
  }
  return value.trim();
}

function stateCode(value: unknown): string {
  if (typeof value !== "string" || !/^[0-9]{2}$/.test(value)) {
    throw new BadRequestException("stateCode must be a 2-digit GST state code");
  }
  return value;
}

function taxMode(value: unknown, field: string): "inclusive" | "exclusive" {
  if (value !== "inclusive" && value !== "exclusive") {
    throw new BadRequestException(`${field} must be inclusive or exclusive`);
  }
  return value;
}
