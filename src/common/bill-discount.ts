import { BadRequestException } from "@nestjs/common";
import type { PoolClient } from "pg";

type Document = {
  header: "purchase_bills" | "sale_invoices";
  lines: "purchase_lines" | "sale_lines";
  foreignKey: "purchase_bill_id" | "sale_invoice_id";
  // Selects tax_mode, bill_discount and intra for document $1.
  context: string;
};

// The bill discount is split across lines in proportion to each line's net after its own discount,
// before tax. Each share is the difference of rounded running totals, so the shares add up to the
// header discount exactly and a zero-value line gets nothing.
export async function taxLines(client: PoolClient, doc: Document, documentId: string): Promise<void> {
  const check = await client.query<{ discount: string; net: string; over: boolean }>(
    `SELECT d.discount_amount::text AS discount, n.net::text AS net, d.discount_amount > n.net AS over
     FROM ${doc.header} d
     CROSS JOIN (
       SELECT COALESCE(SUM(round(qty * rate - discount_amount, 2)), 0) AS net
       FROM ${doc.lines} WHERE ${doc.foreignKey} = $1
     ) n
     WHERE d.id = $1`,
    [documentId],
  );
  const row = check.rows[0];
  if (row?.over) {
    throw new BadRequestException(`bill discountAmount (${row.discount}) cannot exceed subtotal after line discounts (${row.net})`);
  }
  await client.query(
    `WITH ctx AS (${doc.context}),
     nets AS (
       SELECT l.id, l.gst_percent, ctx.tax_mode, ctx.intra, ctx.bill_discount,
         round(l.qty * l.rate - l.discount_amount, 2) AS line_net,
         SUM(round(l.qty * l.rate - l.discount_amount, 2)) OVER () AS bill_net,
         SUM(round(l.qty * l.rate - l.discount_amount, 2)) OVER (ORDER BY l.sort_order, l.id) AS cum_net
       FROM ${doc.lines} l CROSS JOIN ctx
       WHERE l.${doc.foreignKey} = $1
     ),
     allocated AS (
       SELECT id, gst_percent, tax_mode, intra, line_net,
         CASE
           WHEN bill_net = 0 OR bill_discount = 0 OR line_net = 0 THEN 0
           ELSE round(bill_discount * cum_net / bill_net, 2) - round(bill_discount * (cum_net - line_net) / bill_net, 2)
         END AS share
       FROM nets
     ),
     taxed AS (
       SELECT id, intra, share,
         CASE WHEN tax_mode = 'exclusive' THEN line_net - share
              ELSE round((line_net - share) / (1 + gst_percent / 100), 2) END AS taxable,
         CASE WHEN tax_mode = 'exclusive' THEN round((line_net - share) * gst_percent / 100, 2)
              ELSE (line_net - share) - round((line_net - share) / (1 + gst_percent / 100), 2) END AS tax
       FROM allocated
     )
     UPDATE ${doc.lines} l
     SET bill_discount_share = t.share,
       taxable_value = t.taxable,
       cgst_amount = CASE WHEN t.intra THEN round(t.tax / 2, 2) ELSE 0 END,
       sgst_amount = CASE WHEN t.intra THEN t.tax - round(t.tax / 2, 2) ELSE 0 END,
       igst_amount = CASE WHEN t.intra THEN 0 ELSE t.tax END,
       line_total = t.taxable + t.tax
     FROM taxed t
     WHERE l.id = t.id`,
    [documentId],
  );
  await client.query(
    `UPDATE ${doc.header} d
     SET taxable_total = t.taxable, cgst_total = t.cgst, sgst_total = t.sgst, igst_total = t.igst,
       round_off = round(t.line_total, 0) - t.line_total, grand_total = round(t.line_total, 0)
     FROM (
       SELECT COALESCE(SUM(taxable_value), 0) AS taxable, COALESCE(SUM(cgst_amount), 0) AS cgst,
         COALESCE(SUM(sgst_amount), 0) AS sgst, COALESCE(SUM(igst_amount), 0) AS igst,
         COALESCE(SUM(line_total), 0) AS line_total
       FROM ${doc.lines} WHERE ${doc.foreignKey} = $1
     ) t
     WHERE d.id = $1`,
    [documentId],
  );
}
