import { BadRequestException, Injectable, NotFoundException } from "@nestjs/common";
import { isUuid, MembershipService } from "../company/membership.service";
import { Database } from "../db/database";
import { detailsOf, type PaymentDetails, type PaymentMode } from "../common/payment-details";

export type PrintLine = {
  productName: string;
  sku: string;
  hsn: string;
  unitName: string;
  unitCode: string;
  qty: number;
  rate: number;
  discountAmount: number;
  billDiscountShare: number;
  mrp: number | null;
  gstPercent: number;
  taxableValue: number;
  cgstAmount: number;
  sgstAmount: number;
  igstAmount: number;
  lineTotal: number;
  batchNo: string | null;
  expiryDate: string | null;
};

export type PrintDocument = {
  kind: "sale_invoice" | "credit_note" | "purchase_bill" | "debit_note";
  id: string;
  docNo: string;
  docDate: string;
  taxMode: "inclusive" | "exclusive";
  supplyType: "intra" | "inter";
  saleType: "retail" | "wholesale" | null;
  note: string;
  sourceDocNo: string | null;
  staffName: string | null;
  company: {
    legalName: string;
    gstin: string;
    address: string;
    stateCode: string;
    stateName: string;
    phone: string;
    hasLogo: boolean;
    logoUpdatedAt: string | null;
  };
  party: {
    name: string;
    gstin: string | null;
    address: string;
    stateCode: string | null;
    stateName: string | null;
  };
  lines: PrintLine[];
  discountAmount: number;
  taxableTotal: number;
  cgstTotal: number;
  sgstTotal: number;
  igstTotal: number;
  roundOff: number;
  grandTotal: number;
};

export type PrintVoucher = {
  kind: "receipt" | "payment";
  id: string;
  docNo: string;
  docDate: string;
  mode: PaymentMode;
  amount: number;
  note: string;
  sourceDocNo: string;
  sourceDocDate: string;
  sourceGrandTotal: number;
  company: PrintDocument["company"];
  party: PrintDocument["party"];
} & PaymentDetails;

type VoucherRow = {
  id: string;
  status: string;
  doc_no: string | null;
  doc_date: Date | string;
  mode: PrintVoucher["mode"];
  amount: string;
  note: string;
  reference_no: string | null;
  upi_id: string | null;
  card_last4: string | null;
  card_network: string | null;
  source_doc_no: string | null;
  source_doc_date: Date | string;
  source_grand_total: string;
  party_name: string | null;
  party_gstin: string | null;
  party_address: string | null;
  party_state_code: string | null;
  party_state_name: string | null;
  company_legal_name: string | null;
  company_address: string | null;
  company_state_code: string | null;
  company_gstin: string | null;
  company_state_name: string;
  company_phone: string;
  company_logo_updated_at: Date | null;
};

type HeaderRow = {
  id: string;
  status: string;
  doc_no: string | null;
  doc_date: Date | string;
  tax_mode: "inclusive" | "exclusive";
  supply_type: "intra" | "inter" | null;
  sale_type: "retail" | "wholesale" | null;
  note: string;
  source_doc_no: string | null;
  staff_name: string | null;
  party_name: string | null;
  party_gstin: string | null;
  party_address: string | null;
  party_state_code: string | null;
  party_state_name: string | null;
  company_legal_name: string | null;
  company_address: string | null;
  company_state_code: string | null;
  company_gstin: string | null;
  company_state_name: string;
  company_phone: string;
  company_logo_updated_at: Date | null;
  discount_amount: string;
  taxable_total: string;
  cgst_total: string;
  sgst_total: string;
  igst_total: string;
  round_off: string;
  grand_total: string;
};

@Injectable()
export class PrintService {
  constructor(
    private readonly database: Database,
    private readonly membership: MembershipService,
  ) {}

  async saleInvoice(userId: string, companyId: string, id: string): Promise<PrintDocument> {
    await this.membership.requireMember(userId, companyId);
    const header = await this.header(
      id,
      "sale invoice",
      `SELECT i.id, i.status, i.doc_no, i.doc_date, i.tax_mode, i.supply_type, i.sale_type, i.note,
         NULL::text AS source_doc_no, i.staff_name,
         i.customer_name AS party_name, i.customer_gstin AS party_gstin, i.customer_address AS party_address,
         i.customer_state_code AS party_state_code, i.customer_state_name AS party_state_name,
         i.company_legal_name, i.company_address, i.company_state_code, i.company_gstin,
         co.state_name AS company_state_name, co.phone AS company_phone, (SELECT lg.updated_at FROM company_logos lg WHERE lg.company_id = co.id) AS company_logo_updated_at,
         i.discount_amount, i.taxable_total, i.cgst_total, i.sgst_total, i.igst_total, i.round_off, i.grand_total
       FROM sale_invoices i
       JOIN company co ON co.id = i.company_id
       WHERE i.id = $1 AND i.company_id = $2`,
      companyId,
    );
    const lines = await this.lines(
      `SELECT l.product_name, l.sku, l.hsn, l.unit_name, u.code AS unit_code,
         l.qty, l.rate, l.discount_amount, l.bill_discount_share, round(sl.mrp * l.factor, 2) AS mrp, l.gst_percent,
         l.taxable_value, l.cgst_amount, l.sgst_amount, l.igst_amount, l.line_total,
         sl.batch_no, sl.expiry_date
       FROM sale_lines l
       JOIN units u ON u.id = l.unit_id
       LEFT JOIN stock_lots sl ON sl.id = l.lot_id
       WHERE l.sale_invoice_id = $1
       ORDER BY l.sort_order, l.id`,
      header.id,
    );
    return this.document("sale_invoice", header, lines);
  }

  async creditNote(userId: string, companyId: string, id: string): Promise<PrintDocument> {
    await this.membership.requireMember(userId, companyId);
    const header = await this.header(
      id,
      "credit note",
      `SELECT n.id, n.status, n.doc_no, n.doc_date, i.tax_mode, n.supply_type, NULL::text AS sale_type, n.note,
         i.doc_no AS source_doc_no,
         n.customer_name AS party_name, n.customer_gstin AS party_gstin, n.customer_address AS party_address,
         n.customer_state_code AS party_state_code, n.customer_state_name AS party_state_name,
         n.company_legal_name, n.company_address, n.company_state_code, n.company_gstin,
         co.state_name AS company_state_name, co.phone AS company_phone, (SELECT lg.updated_at FROM company_logos lg WHERE lg.company_id = co.id) AS company_logo_updated_at,
         0::numeric AS discount_amount, n.taxable_total, n.cgst_total, n.sgst_total, n.igst_total, n.round_off, n.grand_total
       FROM credit_notes n
       JOIN sale_invoices i ON i.id = n.sale_invoice_id
       JOIN company co ON co.id = n.company_id
       WHERE n.id = $1 AND n.company_id = $2`,
      companyId,
    );
    const lines = await this.lines(
      `SELECT l.product_name, l.sku, l.hsn, l.unit_name, u.code AS unit_code,
         l.qty, l.rate, l.discount_amount, 0::numeric AS bill_discount_share, round(sl.mrp * l.factor, 2) AS mrp, l.gst_percent,
         l.taxable_value, l.cgst_amount, l.sgst_amount, l.igst_amount, l.line_total,
         sl.batch_no, sl.expiry_date
       FROM credit_note_lines l
       JOIN units u ON u.id = l.unit_id
       JOIN sale_lines src ON src.id = l.sale_line_id
       LEFT JOIN stock_lots sl ON sl.id = src.lot_id
       WHERE l.credit_note_id = $1
       ORDER BY l.sort_order, l.id`,
      header.id,
    );
    return this.document("credit_note", header, lines);
  }

  async purchaseBill(userId: string, companyId: string, id: string): Promise<PrintDocument> {
    await this.membership.requireMember(userId, companyId);
    const header = await this.header(
      id,
      "purchase bill",
      `SELECT b.id, b.status, b.doc_no, b.doc_date, b.tax_mode, b.supply_type, NULL::text AS sale_type, b.note,
         NULL::text AS source_doc_no,
         b.supplier_name AS party_name, b.supplier_gstin AS party_gstin, b.supplier_address AS party_address,
         b.supplier_state_code AS party_state_code, b.supplier_state_name AS party_state_name,
         b.company_legal_name, b.company_address, b.company_state_code, b.company_gstin,
         co.state_name AS company_state_name, co.phone AS company_phone, (SELECT lg.updated_at FROM company_logos lg WHERE lg.company_id = co.id) AS company_logo_updated_at,
         b.discount_amount, b.taxable_total, b.cgst_total, b.sgst_total, b.igst_total, b.round_off, b.grand_total
       FROM purchase_bills b
       JOIN company co ON co.id = b.company_id
       WHERE b.id = $1 AND b.company_id = $2`,
      companyId,
    );
    const lines = await this.lines(
      `SELECT l.product_name, l.sku, l.hsn, l.unit_name, u.code AS unit_code,
         l.qty, l.rate, l.discount_amount, l.bill_discount_share, l.mrp, l.gst_percent,
         l.taxable_value, l.cgst_amount, l.sgst_amount, l.igst_amount, l.line_total,
         l.batch_no, l.expiry_date
       FROM purchase_lines l
       JOIN units u ON u.id = l.unit_id
       WHERE l.purchase_bill_id = $1
       ORDER BY l.sort_order, l.id`,
      header.id,
    );
    return this.document("purchase_bill", header, lines);
  }

  async debitNote(userId: string, companyId: string, id: string): Promise<PrintDocument> {
    await this.membership.requireMember(userId, companyId);
    const header = await this.header(
      id,
      "debit note",
      `SELECT n.id, n.status, n.doc_no, n.doc_date, b.tax_mode, n.supply_type, NULL::text AS sale_type, n.note,
         b.doc_no AS source_doc_no,
         n.supplier_name AS party_name, n.supplier_gstin AS party_gstin, n.supplier_address AS party_address,
         n.supplier_state_code AS party_state_code, n.supplier_state_name AS party_state_name,
         n.company_legal_name, n.company_address, n.company_state_code, n.company_gstin,
         co.state_name AS company_state_name, co.phone AS company_phone, (SELECT lg.updated_at FROM company_logos lg WHERE lg.company_id = co.id) AS company_logo_updated_at,
         0::numeric AS discount_amount, n.taxable_total, n.cgst_total, n.sgst_total, n.igst_total, n.round_off, n.grand_total
       FROM debit_notes n
       JOIN purchase_bills b ON b.id = n.purchase_bill_id
       JOIN company co ON co.id = n.company_id
       WHERE n.id = $1 AND n.company_id = $2`,
      companyId,
    );
    const lines = await this.lines(
      `SELECT l.product_name, l.sku, l.hsn, l.unit_name, u.code AS unit_code,
         l.qty, l.rate, l.discount_amount, 0::numeric AS bill_discount_share,
         round((src.mrp / src.factor) * l.factor, 2) AS mrp, l.gst_percent,
         l.taxable_value, l.cgst_amount, l.sgst_amount, l.igst_amount, l.line_total,
         src.batch_no, src.expiry_date
       FROM debit_note_lines l
       JOIN units u ON u.id = l.unit_id
       JOIN purchase_lines src ON src.id = l.purchase_line_id
       WHERE l.debit_note_id = $1
       ORDER BY l.sort_order, l.id`,
      header.id,
    );
    return this.document("debit_note", header, lines);
  }

  async receipt(userId: string, companyId: string, id: string): Promise<PrintVoucher> {
    await this.membership.requireMember(userId, companyId);
    const row = await this.header<VoucherRow>(
      id,
      "receipt",
      `SELECT r.id, r.status, r.doc_no, r.doc_date, r.mode, r.amount, r.note,
         r.reference_no, r.upi_id, r.card_last4, r.card_network,
         i.doc_no AS source_doc_no, i.doc_date AS source_doc_date, i.grand_total AS source_grand_total,
         i.customer_name AS party_name, i.customer_gstin AS party_gstin, i.customer_address AS party_address,
         i.customer_state_code AS party_state_code, i.customer_state_name AS party_state_name,
         i.company_legal_name, i.company_address, i.company_state_code, i.company_gstin,
         co.state_name AS company_state_name, co.phone AS company_phone, (SELECT lg.updated_at FROM company_logos lg WHERE lg.company_id = co.id) AS company_logo_updated_at
       FROM receipts r
       JOIN sale_invoices i ON i.id = r.sale_invoice_id
       JOIN company co ON co.id = r.company_id
       WHERE r.id = $1 AND r.company_id = $2`,
      companyId,
    );
    return voucher("receipt", row);
  }

  async payment(userId: string, companyId: string, id: string): Promise<PrintVoucher> {
    await this.membership.requireMember(userId, companyId);
    const row = await this.header<VoucherRow>(
      id,
      "payment",
      `SELECT p.id, p.status, p.doc_no, p.doc_date, p.mode, p.amount, p.note,
         p.reference_no, p.upi_id, p.card_last4, p.card_network,
         b.doc_no AS source_doc_no, b.doc_date AS source_doc_date, b.grand_total AS source_grand_total,
         b.supplier_name AS party_name, b.supplier_gstin AS party_gstin, b.supplier_address AS party_address,
         b.supplier_state_code AS party_state_code, b.supplier_state_name AS party_state_name,
         b.company_legal_name, b.company_address, b.company_state_code, b.company_gstin,
         co.state_name AS company_state_name, co.phone AS company_phone, (SELECT lg.updated_at FROM company_logos lg WHERE lg.company_id = co.id) AS company_logo_updated_at
       FROM payments p
       JOIN purchase_bills b ON b.id = p.purchase_bill_id
       JOIN company co ON co.id = p.company_id
       WHERE p.id = $1 AND p.company_id = $2`,
      companyId,
    );
    return voucher("payment", row);
  }

  private async header<Row extends { status: string } = HeaderRow>(id: string, label: string, sql: string, companyId: string): Promise<Row> {
    if (!isUuid(id)) throw new BadRequestException(`Invalid ${label} id`);
    const result = await this.database.pool.query<Row>(sql, [id, companyId]);
    const row = result.rows[0];
    if (!row) throw new NotFoundException(`${title(label)} not found`);
    if (row.status !== "posted") throw new BadRequestException(`Only a posted ${label} can be printed`);
    return row;
  }

  private async lines(sql: string, documentId: string): Promise<PrintLine[]> {
    const result = await this.database.pool.query(sql, [documentId]);
    return result.rows.map((row) => ({
      productName: String(row.product_name),
      sku: String(row.sku),
      hsn: String(row.hsn),
      unitName: String(row.unit_name),
      unitCode: String(row.unit_code),
      qty: Number(row.qty),
      rate: Number(row.rate),
      discountAmount: Number(row.discount_amount),
      billDiscountShare: Number(row.bill_discount_share),
      mrp: row.mrp === null ? null : Number(row.mrp),
      gstPercent: Number(row.gst_percent),
      taxableValue: Number(row.taxable_value),
      cgstAmount: Number(row.cgst_amount),
      sgstAmount: Number(row.sgst_amount),
      igstAmount: Number(row.igst_amount),
      lineTotal: Number(row.line_total),
      batchNo: (row.batch_no as string | null) ?? null,
      expiryDate: row.expiry_date ? day(row.expiry_date as Date | string) : null,
    }));
  }

  private document(kind: PrintDocument["kind"], row: HeaderRow, lines: PrintLine[]): PrintDocument {
    return {
      kind,
      id: row.id,
      docNo: row.doc_no ?? "",
      docDate: day(row.doc_date),
      taxMode: row.tax_mode,
      supplyType: row.supply_type ?? "intra",
      saleType: row.sale_type,
      note: row.note,
      sourceDocNo: row.source_doc_no,
      staffName: row.staff_name ?? null,
      company: company(row),
      party: party(row),
      lines,
      discountAmount: Number(row.discount_amount),
      taxableTotal: Number(row.taxable_total),
      cgstTotal: Number(row.cgst_total),
      sgstTotal: Number(row.sgst_total),
      igstTotal: Number(row.igst_total),
      roundOff: Number(row.round_off),
      grandTotal: Number(row.grand_total),
    };
  }
}

type PartyColumns = Pick<
  HeaderRow,
  | "party_name"
  | "party_gstin"
  | "party_address"
  | "party_state_code"
  | "party_state_name"
  | "company_legal_name"
  | "company_address"
  | "company_state_code"
  | "company_gstin"
  | "company_state_name"
  | "company_phone"
  | "company_logo_updated_at"
>;

function company(row: PartyColumns): PrintDocument["company"] {
  return {
    legalName: row.company_legal_name ?? "",
    gstin: (row.company_gstin ?? "").trim(),
    address: row.company_address ?? "",
    stateCode: (row.company_state_code ?? "").trim(),
    stateName: row.company_state_name,
    phone: row.company_phone,
    hasLogo: row.company_logo_updated_at !== null,
    logoUpdatedAt: row.company_logo_updated_at?.toISOString() ?? null,
  };
}

function party(row: PartyColumns): PrintDocument["party"] {
  return {
    name: row.party_name ?? "",
    gstin: row.party_gstin?.trim() || null,
    address: row.party_address ?? "",
    stateCode: row.party_state_code?.trim() || null,
    stateName: row.party_state_name,
  };
}

function voucher(kind: PrintVoucher["kind"], row: VoucherRow): PrintVoucher {
  return {
    kind,
    id: row.id,
    docNo: row.doc_no ?? "",
    docDate: day(row.doc_date),
    mode: row.mode,
    amount: Number(row.amount),
    note: row.note,
    ...detailsOf(row),
    sourceDocNo: row.source_doc_no ?? "",
    sourceDocDate: day(row.source_doc_date),
    sourceGrandTotal: Number(row.source_grand_total),
    company: company(row),
    party: party(row),
  };
}

function title(label: string): string {
  return label.replace(/\b\w/g, (letter) => letter.toUpperCase());
}

function day(value: Date | string): string {
  if (typeof value === "string") return value.slice(0, 10);
  return `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, "0")}-${String(value.getDate()).padStart(2, "0")}`;
}
