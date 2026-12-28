import { BadRequestException, ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import type { PoolClient } from "pg";
import { billingOf, startTrial, type CompanyBilling, type Queryable } from "../billing/billing-store";
import { knownFields } from "../common/body";
import { shopToday } from "../common/dates";
import { assertGstinState, gstinValue } from "../common/gst";
import { financialYear } from "../common/series";
import { Database } from "../db/database";
import { effective } from "../document-series/document-series.service";
import { imageOf } from "./logo-image";
import { MembershipService } from "./membership.service";

const companyFields = [
  "legalName",
  "address",
  "stateCode",
  "stateName",
  "gstin",
  "phone",
  "retailTaxMode",
  "wholesaleTaxMode",
  "separateServiceSeries",
];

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
  separateServiceSeries: boolean;
  hasLogo: boolean;
  logoUpdatedAt: string | null;
  updatedAt: string;
  billing: CompanyBilling;
};

export type CompanyLogo = { data: Buffer; mime: string; etag: string };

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
  separate_service_series: boolean;
  logo_updated_at: Date | null;
  updated_at: Date;
};

const companySelect = `
  SELECT c.id, c.legal_name, c.address, c.state_code, c.state_name, c.gstin, c.phone,
    c.retail_tax_mode, c.wholesale_tax_mode, c.separate_service_series, c.updated_at,
    lg.updated_at AS logo_updated_at, m.role
  FROM company c
  JOIN company_members m ON m.company_id = c.id
  LEFT JOIN company_logos lg ON lg.company_id = c.id`;

@Injectable()
export class CompanyService {
  constructor(
    private readonly database: Database,
    private readonly membership: MembershipService,
  ) {}

  async list(userId: string): Promise<Company[]> {
    const result = await this.database.pool.query<CompanyRow>(`${companySelect} WHERE m.user_id = $1 ORDER BY c.legal_name, c.id`, [userId]);
    return withBilling(this.database.pool, result.rows);
  }

  async get(userId: string, companyId: string): Promise<Company> {
    await this.membership.requireMember(userId, companyId);
    return this.read(userId, companyId);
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
    const separateServiceSeries = "separateServiceSeries" in input ? booleanField(input.separateServiceSeries, "separateServiceSeries") : false;

    const client = await this.database.pool.connect();
    try {
      await client.query("BEGIN");
      const inserted = await client.query<CompanyRow>(
        `INSERT INTO company (
           legal_name, address, state_code, state_name, gstin, phone, retail_tax_mode, wholesale_tax_mode, separate_service_series
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         RETURNING *`,
        [legalName, address, code, stateName, gstin, phone, retailTaxMode, wholesaleTaxMode, separateServiceSeries],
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
      await startTrial(client, userId, companyId);
      const [company] = await withBilling(client, [{ ...inserted.rows[0], logo_updated_at: null, role: "owner" }]);
      await client.query("COMMIT");
      return company;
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
    const separate = "separateServiceSeries" in input ? booleanField(input.separateServiceSeries, "separateServiceSeries") : null;
    if (separate !== null) set("separate_service_series", separate);
    if (sets.length === 0) {
      throw new BadRequestException("No fields to update");
    }

    sets.push("updated_at = now()");
    values.push(companyId);
    const client = await this.database.pool.connect();
    try {
      await client.query("BEGIN");
      const current = await client.query<{ gstin: string; state_code: string; separate_service_series: boolean }>(
        "SELECT gstin, state_code, separate_service_series FROM company WHERE id = $1 FOR UPDATE",
        [companyId],
      );
      if ("gstin" in input || "stateCode" in input) {
        assertGstinState(
          "gstin" in input ? gstinValue(input.gstin) : current.rows[0].gstin.trim(),
          "stateCode" in input ? stateCode(input.stateCode) : current.rows[0].state_code,
        );
      }
      if (separate && !current.rows[0].separate_service_series) await assertServicePrefixFree(client, companyId);
      await client.query(`UPDATE company SET ${sets.join(", ")} WHERE id = $${values.length}`, values);
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw mapCompanyError(error);
    } finally {
      client.release();
    }
    return this.read(userId, companyId);
  }

  async saveLogo(userId: string, companyId: string, body: Buffer): Promise<Company> {
    await this.membership.requireOwner(userId, companyId);
    const image = imageOf(body);
    await this.database.pool.query(
      `INSERT INTO company_logos (company_id, data, mime) VALUES ($1, $2, $3)
       ON CONFLICT (company_id) DO UPDATE SET data = EXCLUDED.data, mime = EXCLUDED.mime, updated_at = now()`,
      [companyId, body, image.mime],
    );
    return this.read(userId, companyId);
  }

  async deleteLogo(userId: string, companyId: string): Promise<Company> {
    await this.membership.requireOwner(userId, companyId);
    await this.database.pool.query("DELETE FROM company_logos WHERE company_id = $1", [companyId]);
    return this.read(userId, companyId);
  }

  async logo(userId: string, companyId: string): Promise<CompanyLogo> {
    await this.membership.requireMember(userId, companyId);
    const result = await this.database.pool.query<{ data: Buffer; mime: string; version: string }>(
      `SELECT data, mime, (extract(epoch FROM updated_at) * 1000000)::bigint::text AS version FROM company_logos WHERE company_id = $1`,
      [companyId],
    );
    const row = result.rows[0];
    if (!row) throw new NotFoundException("Company has no logo");
    return { data: row.data, mime: row.mime, etag: `"${row.version}"` };
  }

  private async read(userId: string, companyId: string): Promise<Company> {
    const result = await this.database.pool.query<CompanyRow>(`${companySelect} WHERE c.id = $1 AND m.user_id = $2`, [companyId, userId]);
    return (await withBilling(this.database.pool, result.rows))[0];
  }
}

async function withBilling(db: Queryable, rows: CompanyRow[]): Promise<Company[]> {
  const billing = await billingOf(db, rows.map((row) => row.id));
  return rows.map((row) => toCompany(row, billing.get(row.id)!));
}

// Turning on the service series puts its prefix into use, so it must not already belong to another document type.
async function assertServicePrefixFree(client: PoolClient, companyId: string): Promise<void> {
  const fy = financialYear(shopToday());
  const series = await effective(client, companyId, fy);
  const service = series.find((item) => item.docType === "service_sale_invoice")!;
  const clash = series.find((item) => item.docType !== "service_sale_invoice" && item.prefix === service.prefix);
  if (clash) {
    throw new ConflictException(
      `prefix ${service.prefix} is already used by ${clash.docType} in ${fy}; change the service_sale_invoice prefix before turning on separateServiceSeries`,
    );
  }
}

function toCompany(row: CompanyRow, billing: CompanyBilling): Company {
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
    separateServiceSeries: row.separate_service_series,
    hasLogo: row.logo_updated_at !== null,
    logoUpdatedAt: row.logo_updated_at?.toISOString() ?? null,
    updatedAt: row.updated_at.toISOString(),
    billing,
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

function booleanField(value: unknown, field: string): boolean {
  if (typeof value !== "boolean") {
    throw new BadRequestException(`${field} must be a boolean`);
  }
  return value;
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
