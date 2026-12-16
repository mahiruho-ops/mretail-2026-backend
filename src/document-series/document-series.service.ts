import { BadRequestException, ConflictException, Injectable } from "@nestjs/common";
import type { PoolClient } from "pg";
import { knownFields } from "../common/body";
import { shopToday } from "../common/dates";
import { defaultPrefixes, docNumber, docTypes, financialYear, type DocType } from "../common/series";
import { MembershipService } from "../company/membership.service";
import { Database } from "../db/database";

export type DocumentSeries = {
  docType: DocType;
  fy: string;
  prefix: string;
  nextNumber: number;
  nextDocNo: string;
  editable: boolean;
};

type SeriesRow = { doc_type: DocType; fy: string; prefix: string; next_number: number };

@Injectable()
export class DocumentSeriesService {
  constructor(
    private readonly database: Database,
    private readonly membership: MembershipService,
  ) {}

  async list(userId: string, companyId: string, query: unknown) {
    await this.membership.requireMember(userId, companyId);
    const input = query && typeof query === "object" ? (query as Record<string, unknown>) : {};
    const fy = fyParam(input.fy);
    const client = await this.database.pool.connect();
    try {
      return { fy, items: await effective(client, companyId, fy) };
    } finally {
      client.release();
    }
  }

  async update(userId: string, companyId: string, docType: string, body: unknown): Promise<DocumentSeries> {
    await this.membership.requireOwner(userId, companyId);
    if (!docTypes.includes(docType as DocType)) throw new BadRequestException(`docType must be one of ${docTypes.join(", ")}`);
    if (!body || typeof body !== "object" || Array.isArray(body)) throw new BadRequestException("Expected an object");
    const input = knownFields(body as Record<string, unknown>, ["prefix", "fy"]);
    const fy = fyParam(input.fy);
    if (typeof input.prefix !== "string" || !/^[A-Za-z0-9-]{1,3}$/.test(input.prefix.trim())) {
      throw new BadRequestException("prefix must be 1 to 3 letters, digits, or hyphens, so the document number stays within the 16 characters GST allows");
    }
    const prefix = input.prefix.trim().toUpperCase();
    const client = await this.database.pool.connect();
    try {
      await client.query("BEGIN");
      const company = await client.query<{ separate_service_series: boolean }>(
        "SELECT separate_service_series FROM company WHERE id = $1 FOR UPDATE",
        [companyId],
      );
      const current = await effective(client, companyId, fy);
      // The service series only holds its prefix while the company uses it; turning it on checks for a clash then.
      const reserved = (series: DocumentSeries) => series.docType !== "service_sale_invoice" || company.rows[0].separate_service_series;
      const clash = current.find((series) => series.docType !== docType && series.prefix === prefix && (reserved(series) || docType === "service_sale_invoice"));
      if (clash) throw new ConflictException(`prefix ${prefix} is already used by ${clash.docType} in ${fy}`);
      const mine = current.find((series) => series.docType === docType)!;
      if (!mine.editable) throw new BadRequestException(`a ${docType} is already posted in ${fy}; its prefix cannot change`);
      const saved = await client.query(
        `INSERT INTO document_series (company_id, doc_type, fy, prefix) VALUES ($1, $2, $3, $4)
         ON CONFLICT (company_id, doc_type, fy) DO UPDATE SET prefix = EXCLUDED.prefix
         WHERE document_series.next_number = 1`,
        [companyId, docType, fy, prefix],
      );
      if (saved.rowCount === 0) throw new BadRequestException(`a ${docType} is already posted in ${fy}; its prefix cannot change`);
      await client.query("COMMIT");
      return { ...mine, prefix, nextDocNo: docNumber(prefix, fy, mine.nextNumber) };
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }
}

export async function effective(client: PoolClient, companyId: string, fy: string): Promise<DocumentSeries[]> {
  const rows = await client.query<SeriesRow>(
    `SELECT DISTINCT ON (doc_type) doc_type, fy, prefix, next_number
     FROM document_series
     WHERE company_id = $1 AND fy <= $2
     ORDER BY doc_type, fy DESC`,
    [companyId, fy],
  );
  const byType = new Map(rows.rows.map((row) => [row.doc_type, row]));
  return docTypes.map((docType) => {
    const row = byType.get(docType);
    const prefix = row?.prefix ?? defaultPrefixes[docType];
    const nextNumber = row && row.fy === fy ? row.next_number : 1;
    return { docType, fy, prefix, nextNumber, nextDocNo: docNumber(prefix, fy, nextNumber), editable: nextNumber === 1 };
  });
}

function fyParam(value: unknown): string {
  if (value === undefined || value === "") return financialYear(shopToday());
  if (typeof value !== "string" || !/^\d{4}-\d{2}$/.test(value) || (Number(value.slice(0, 4)) + 1) % 100 !== Number(value.slice(5))) {
    throw new BadRequestException("fy must be one financial year, like 2026-27");
  }
  return value;
}
