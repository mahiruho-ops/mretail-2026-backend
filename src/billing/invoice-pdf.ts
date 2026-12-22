import PDFDocument from "pdfkit";
import { registerFonts, write } from "../reports/report-pdf";
import type { BillingOrder } from "./billing-store";

const MARGIN = 40;
const INK = "#1F1F1F";
const MUTED = "#5F5E58";
const LINE = "#BFBDB4";

type Doc = InstanceType<typeof PDFDocument>;

const money = new Intl.NumberFormat("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const longDate = new Intl.DateTimeFormat("en-IN", { day: "2-digit", month: "short", year: "numeric", timeZone: "Asia/Kolkata" });

export function invoicePdf(order: BillingOrder): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: "A4",
      margin: MARGIN,
      info: { Title: `Tax Invoice ${order.invoiceNo} - ${order.buyer.legalName}`, Author: order.seller.legalName },
    });
    const chunks: Buffer[] = [];
    doc.on("data", (chunk: Buffer) => chunks.push(chunk));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
    try {
      registerFonts(doc);
      draw(doc, order);
      doc.end();
    } catch (error) {
      reject(error);
    }
  });
}

function draw(doc: Doc, order: BillingOrder): void {
  const width = doc.page.width - 2 * MARGIN;
  const half = width / 2 - 10;
  let y = MARGIN;
  write(doc, "TAX INVOICE", MARGIN, y, { size: 16, weight: "bold", width, align: "right" });
  write(doc, order.seller.legalName, MARGIN, y, { size: 13, weight: "bold", width: width - 140 });
  y += 22;
  for (const text of [order.seller.address, `GSTIN: ${order.seller.gstin}`, `State: ${order.seller.stateName} (${order.seller.stateCode})`]) {
    write(doc, text, MARGIN, y, { size: 9, color: MUTED, width });
    y += 13;
  }
  y += 8;
  rule(doc, y, width);
  y += 10;

  const top = y;
  write(doc, "Bill to", MARGIN, y, { size: 8, color: MUTED, width: half });
  y += 12;
  write(doc, order.buyer.legalName, MARGIN, y, { size: 10.5, weight: "bold", width: half });
  y += 15;
  for (const text of [order.buyer.address, `GSTIN: ${order.buyer.gstin || "Unregistered"}`, `State: ${order.buyer.stateName} (${order.buyer.stateCode})`]) {
    if (!text) continue;
    write(doc, text, MARGIN, y, { size: 9, color: MUTED, width: half });
    y += 13;
  }
  const facts: Array<[string, string]> = [
    ["Invoice no", order.invoiceNo ?? ""],
    ["Invoice date", order.invoiceDate ? longDate.format(new Date(`${order.invoiceDate}T12:00:00+05:30`)) : ""],
    ["Place of supply", `${order.buyer.stateName} (${order.buyer.stateCode})`],
    ["Payment", paymentLine(order)],
  ];
  let right = top;
  const factX = MARGIN + width / 2 + 10;
  for (const [label, value] of facts) {
    write(doc, label, factX, right, { size: 8.5, color: MUTED, width: 80 });
    write(doc, value, factX + 82, right, { size: 8.5, width: half - 82 });
    right += 14;
  }
  y = Math.max(y, right) + 14;

  const columns = [width - 170, 70, 100];
  doc.rect(MARGIN, y, width, 18).fillColor("#F3F2EE").fill();
  rule(doc, y, width);
  rule(doc, y + 18, width);
  row(doc, y + 4, columns, ["Description", "SAC", "Amount (INR)"], "bold");
  y += 24;
  const period = order.periodStartsAt && order.periodEndsAt ? `, ${longDate.format(new Date(order.periodStartsAt))} to ${longDate.format(new Date(order.periodEndsAt))}` : "";
  row(doc, y, columns, [`${order.planName} subscription${period}`, order.sacCode, money.format(order.baseAmountPaise / 100)]);
  y += 16;
  if (order.seasonalDiscountPaise > 0) {
    row(doc, y, columns, [`Less: ${order.seasonalOfferName ?? "Seasonal offer"}`, "", `-${money.format(order.seasonalDiscountPaise / 100)}`]);
    y += 16;
  }
  if (order.couponDiscountPaise > 0) {
    row(doc, y, columns, [`Less: coupon ${order.couponCode ?? ""}`, "", `-${money.format(order.couponDiscountPaise / 100)}`]);
    y += 16;
  }
  rule(doc, y, width);
  y += 6;
  const halfRate = order.taxPercent / 2;
  const totals: Array<[string, number, boolean]> = [
    ["Taxable value", order.taxableAmountPaise, false],
    ...(order.supplyType === "intra"
      ? ([
          [`CGST @ ${halfRate}%`, order.cgstPaise, false],
          [`SGST @ ${halfRate}%`, order.sgstPaise, false],
        ] as Array<[string, number, boolean]>)
      : ([[`IGST @ ${order.taxPercent}%`, order.igstPaise, false]] as Array<[string, number, boolean]>)),
    ["Total", order.totalAmountPaise, true],
  ];
  for (const [label, paise, bold] of totals) {
    if (bold) {
      rule(doc, y - 2, width, 0.8);
      y += 4;
    }
    row(doc, y, columns, ["", label, money.format(paise / 100)], bold ? "bold" : "regular", true);
    y += 16;
  }
  rule(doc, y, width, 0.8);
  y += 18;
  write(doc, "Tax on this supply is not payable on reverse charge.", MARGIN, y, { size: 8.5, color: MUTED, width });
  y += 13;
  write(doc, "This is a computer-generated invoice and needs no signature.", MARGIN, y, { size: 8.5, color: MUTED, width });
}

function paymentLine(order: BillingOrder): string {
  if (order.paymentMethod === "razorpay") return `Razorpay ${order.razorpayPaymentId ?? ""}`.trim();
  return order.manualReference ? `Manual, ref ${order.manualReference}` : "Manual";
}

function row(doc: Doc, y: number, widths: number[], values: string[], weight: "regular" | "bold" = "regular", labelRight = false): void {
  let x = MARGIN;
  values.forEach((value, index) => {
    const align = index === 0 ? "left" : "right";
    const span = labelRight && index === 1 ? widths[0] + widths[1] : widths[index];
    const left = labelRight && index === 1 ? MARGIN : x;
    if (value) write(doc, value, left + 4, y, { size: 9, weight, color: INK, width: span - 8, align: index === 1 && !labelRight ? "left" : align });
    x += widths[index];
  });
}

function rule(doc: Doc, y: number, width: number, lineWidth = 0.5): void {
  doc.moveTo(MARGIN, y).lineTo(MARGIN + width, y).lineWidth(lineWidth).strokeColor(LINE).stroke();
}
