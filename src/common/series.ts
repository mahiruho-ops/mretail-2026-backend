import type { PoolClient } from "pg";

export const docTypes = [
  "opening_stock",
  "purchase_bill",
  "payment",
  "debit_note",
  "sale_invoice",
  "service_sale_invoice",
  "receipt",
  "credit_note",
] as const;
export type DocType = (typeof docTypes)[number];

export const defaultPrefixes: Record<DocType, string> = {
  opening_stock: "OS",
  purchase_bill: "PB",
  payment: "PAY",
  debit_note: "DN",
  sale_invoice: "INV",
  service_sale_invoice: "SRV",
  receipt: "RCT",
  credit_note: "CN",
};

export function financialYear(iso: string): string {
  const year = Number(iso.slice(0, 4));
  const month = Number(iso.slice(5, 7));
  const start = month >= 4 ? year : year - 1;
  return `${start}-${String((start + 1) % 100).padStart(2, "0")}`;
}

export function docNumber(prefix: string, fy: string, number: number): string {
  return `${prefix}/${fy}/${String(number).padStart(4, "0")}`;
}

// A new financial year starts with the prefix of the latest earlier year for that document type.
export async function takeNumbers(client: PoolClient, companyId: string, docType: DocType, fy: string, count: number): Promise<string[]> {
  await client.query(
    `INSERT INTO document_series (company_id, doc_type, fy, prefix)
     VALUES ($1, $2, $3, COALESCE(
       (SELECT prefix FROM document_series WHERE company_id = $1 AND doc_type = $2 AND fy < $3 ORDER BY fy DESC LIMIT 1),
       $4))
     ON CONFLICT (company_id, doc_type, fy) DO NOTHING`,
    [companyId, docType, fy, defaultPrefixes[docType]],
  );
  const series = await client.query<{ next_number: number; prefix: string }>(
    "SELECT next_number, prefix FROM document_series WHERE company_id = $1 AND doc_type = $2 AND fy = $3 FOR UPDATE",
    [companyId, docType, fy],
  );
  await client.query(
    "UPDATE document_series SET next_number = next_number + $4 WHERE company_id = $1 AND doc_type = $2 AND fy = $3",
    [companyId, docType, fy, count],
  );
  const { next_number: next, prefix } = series.rows[0];
  return Array.from({ length: count }, (_, index) => docNumber(prefix, fy, next + index));
}
